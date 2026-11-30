import * as Schema from "effect/Schema";

import { EnvironmentId, GitRefName, ProjectId, ThreadId } from "./baseSchemas.ts";

/** Moves a thread, with its history and branch, to a linked R3 environment. */
export const R3ThreadMoveInput = Schema.Struct({
  threadId: ThreadId,
  targetEnvironmentId: EnvironmentId,
  /** The project there; by default the one whose checkout has this thread's git remote. */
  targetProjectId: Schema.optional(ProjectId),
  /** Carry uncommitted changes in a pushed WIP commit on `transfer/<thread>` instead of refusing. */
  includeUncommitted: Schema.optional(Schema.Boolean),
});
export type R3ThreadMoveInput = typeof R3ThreadMoveInput.Type;

export const R3ThreadMoveResult = Schema.Struct({
  sourceThreadId: ThreadId,
  targetEnvironmentId: EnvironmentId,
  targetProjectId: ProjectId,
  targetThreadId: ThreadId,
  branch: Schema.NullOr(GitRefName),
  /** The pushed branch holding the WIP commit, when uncommitted changes moved. */
  uncommittedBranch: Schema.NullOr(GitRefName),
});
export type R3ThreadMoveResult = typeof R3ThreadMoveResult.Type;

export class R3ThreadMoveError extends Schema.TaggedError<R3ThreadMoveError>()(
  "R3ThreadMoveError",
  { message: Schema.String },
) {}
