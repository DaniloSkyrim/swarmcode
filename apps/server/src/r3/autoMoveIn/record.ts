import { R3MoveInRecord, type R3MoveInMode } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const MOVE_IN_RECORD_FILE = "r3-move-in.json";

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(R3MoveInRecord));

const prettyJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const recordPath = Effect.fn("R3AutoMoveIn.recordPath")(function* (stateDir: string) {
  return (yield* Path.Path).join(stateDir, MOVE_IN_RECORD_FILE);
});

/** Whether this server runs on T3 Code's own home, where T3's own server would fight it for the lock. */
export const servesT3Home = Effect.fn("R3AutoMoveIn.servesT3Home")(function* (stateDir: string) {
  const path = yield* Path.Path;
  return path.resolve(stateDir) === path.join(yield* HostProcess.HomeDirectory, ".t3", "userdata");
});

/** The record, or none when it is missing. One that can't be read counts as missing. */
export const readMoveInRecord = Effect.fn("R3AutoMoveIn.readRecord")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* recordPath(stateDir);
  const raw = yield* fs.readFileString(file).pipe(Effect.option);
  if (Option.isNone(raw)) return Option.none<R3MoveInRecord>();
  return yield* decodeRecord(raw.value).pipe(
    Effect.asSome,
    Effect.catch((cause) =>
      Effect.logWarning("R3 move-in: its record is unreadable; deciding again", {
        file,
        cause,
      }).pipe(Effect.as(Option.none<R3MoveInRecord>())),
    ),
  );
});

/** Written to a temp file and renamed, so a crash leaves the old record or the new one. */
export const writeMoveInRecord = Effect.fn("R3AutoMoveIn.writeRecord")(function* (
  stateDir: string,
  record: R3MoveInRecord,
) {
  yield* writeFileStringAtomically({
    filePath: yield* recordPath(stateDir),
    contents: prettyJson(record),
  });
});

export type MoveInDecision =
  | { readonly kind: "done" }
  | {
      readonly kind: "run";
      readonly mode: R3MoveInMode;
      /** The record of an earlier attempt that did not finish. */
      readonly previous: R3MoveInRecord | null;
    };

/** What T3's home already holds, read before the move-in touches it. */
export interface MoveInTarget {
  /** The home's `environment-id`, or null when there is none. */
  readonly environmentId: string | null;
  /** Whether someone used this home's database: projects, threads, sign-ins or links. */
  readonly hasContent: boolean;
  /** Whether this home is paired with T3 Connect. Adopt copies R3's own pairing in early. */
  readonly hasRelayPairing: boolean;
}

/**
 * Adopt replaces the home's identity and database, so it reruns only over its own half-copy; a
 * home T3 Code used since (its own id, or any content) merges. Files alone aren't use: R3's CLI
 * writes an id and an empty database before R3 first starts here.
 */
export function decideMoveIn(input: {
  readonly record: R3MoveInRecord | null;
  readonly target: MoveInTarget;
}): MoveInDecision {
  const { record, target } = input;
  if (record?.status === "done") return { kind: "done" };
  if (record === null) {
    const used = target.hasContent || target.hasRelayPairing;
    return { kind: "run", mode: used ? "merge" : "adopt", previous: null };
  }
  const usedSince =
    target.hasContent ||
    (target.environmentId !== null && target.environmentId !== record.sourceEnvironmentId);
  return {
    kind: "run",
    mode: record.mode === "adopt" && !usedSince ? "adopt" : "merge",
    previous: record,
  };
}
