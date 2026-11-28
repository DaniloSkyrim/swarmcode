import * as Effect from "effect/Effect";
import { R3UpdateDrainRecord, type OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isR3UpdatePlatform } from "@t3tools/shared/r3ReleaseFeed";
import * as Clock from "effect/Clock";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** How long after the installer arms a boot drain the relaunched build still honors it. */
export const STALE_BOOT_DRAIN_MS = 10 * 60_000;

export const honorsBootDrain = (writtenAt: number | undefined, now: number) =>
  writtenAt !== undefined && now - writtenAt <= STALE_BOOT_DRAIN_MS;

export const makeUpdateDrain = () => {
  let admitted = 0;
  let lease: { readonly token: string; readonly until: number } | undefined;

  const admit = (now: number) => {
    if (lease && lease.until > now) return false;
    admitted += 1;
    return true;
  };
  const release = () => {
    admitted -= 1;
  };
  const close = (token: string, now: number) => {
    if (admitted !== 0 || (lease && lease.until > now && lease.token !== token)) return false;
    lease = { token, until: now + 5 * 60_000 };
    return true;
  };
  const reopen = (token: string) => {
    if (lease?.token === token) lease = undefined;
  };
  return { admit, release, close, reopen };
};

export const r3UpdateDrain = makeUpdateDrain();

export function startsR3Work(type: OrchestrationV2ServerCommand["type"]) {
  return (
    type === "message.dispatch" ||
    type === "thread.guest-message.submit" ||
    type === "prepared-run.release" ||
    type === "prepared-run.retry" ||
    type === "runtime-request.respond" ||
    type === "thread.fork" ||
    type === "thread.merge_back"
  );
}

export const withR3UpdateAdmission = <A, E, R>(effect: Effect.Effect<A, E, R>, rejected: E) =>
  Effect.acquireUseRelease(
    Clock.currentTimeMillis.pipe(Effect.map(r3UpdateDrain.admit)),
    (admitted) => (admitted ? effect : Effect.fail(rejected)),
    (admitted) => (admitted ? Effect.sync(r3UpdateDrain.release) : Effect.void),
  );

const decodeDrain = Schema.decodeEffect(Schema.fromJsonString(R3UpdateDrainRecord));

export const initializeR3UpdateDrain = Effect.fn("r3Update.initializeDrain")(function* (
  state: string,
) {
  const env = yield* HostProcess.Environment;
  if (env.T3CODE_APP_FLAVOR !== "r3" || !isR3UpdatePlatform(yield* HostProcess.Platform)) return;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  if (state !== path.join(home, ".r3-code", "userdata")) return;
  const fs = yield* FileSystem.FileSystem;
  const file = path.join(state, "update-drain.json");
  const record = yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodeDrain),
    Effect.catch(() => Effect.undefined),
  );
  if (!record?.blockOnBoot) return;
  const now = yield* Clock.currentTimeMillis;
  // The installer arms this right before quitting and clears it once the new build is healthy.
  // A record older than that window was left by an installer that died; honoring it would hold
  // new work on every launch until the next update run.
  const writtenAt = yield* fs.stat(file).pipe(
    Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
    Effect.catch(() => Effect.undefined),
  );
  if (!honorsBootDrain(writtenAt, now)) return;
  r3UpdateDrain.close(record.token, now);
});
