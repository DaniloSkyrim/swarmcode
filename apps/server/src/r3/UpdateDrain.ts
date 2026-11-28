import * as Effect from "effect/Effect";
import { R3UpdateDrainRecord, type OrchestrationV2ServerCommand } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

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
  if (env.T3CODE_APP_FLAVOR !== "r3" || (yield* HostProcess.Platform) !== "darwin") return;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  if (state !== path.join(home, ".r3-code", "userdata")) return;
  const fs = yield* FileSystem.FileSystem;
  const record = yield* fs.readFileString(path.join(state, "update-drain.json")).pipe(
    Effect.flatMap(decodeDrain),
    Effect.catch(() => Effect.undefined),
  );
  if (record?.blockOnBoot) r3UpdateDrain.close(record.token, yield* Clock.currentTimeMillis);
});
