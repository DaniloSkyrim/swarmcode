import {
  BotOperationError,
  isRuntimeModeAbove,
  type BotId,
  type BotRecord,
  type BotUpdateInput,
  type OrchestrationV2LinkOrigin,
  type ProjectId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export interface BotFactoryCaller {
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  /** The link a linked environment's thread called through; `threadId` is that environment's. */
  readonly linkOrigin?: OrchestrationV2LinkOrigin | undefined;
  readonly botId?: BotId | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly existingProjectIds: ReadonlySet<ProjectId>;
}

type Grants = Pick<
  BotUpdateInput,
  | "assignedProjectIds"
  | "connectedAppIds"
  | "connectedAppScopes"
  | "browserProfileId"
  | "defaultRuntimeMode"
>;

const selfEditFields = new Set<keyof BotUpdateInput>([
  "id",
  "name",
  "handle",
  "title",
  "description",
  "rolePrompt",
  "preferredModelSelection",
  "avatar",
]);

export const validateSelfEdit = Effect.fn("BotFactory.validateSelfEdit")(function* (
  bot: BotRecord,
  patch: BotUpdateInput,
) {
  if (bot.archivedAt !== null) {
    return yield* new BotOperationError({ message: "An archived bot cannot edit itself." });
  }
  const field = (Object.keys(patch) as Array<keyof BotUpdateInput>).find(
    (key) => patch[key] !== undefined && !selfEditFields.has(key),
  );
  if (field !== undefined) {
    return yield* new BotOperationError({
      message: `A bot cannot change its own ${field}. Use the Bots UI.`,
    });
  }
});

export const validateFactoryGrants = Effect.fn("BotFactory.validateGrants")(function* (
  caller: BotFactoryCaller,
  creator: BotRecord | null,
  grants: Grants,
) {
  const missingProject = grants.assignedProjectIds?.find(
    (id) => !caller.existingProjectIds.has(id),
  );
  if (missingProject !== undefined) {
    return yield* new BotOperationError({ message: `Project ${missingProject} does not exist.` });
  }
  const grantedApps = creator?.connectedAppIds ?? [];
  const missingApp = grants.connectedAppIds?.find((id) => !grantedApps.includes(id));
  if (missingApp !== undefined) {
    return yield* new BotOperationError({
      message: `Connected app ${missingApp} is outside the caller's bot grants. Grant it in the Bots UI.`,
    });
  }
  if (grants.connectedAppScopes !== undefined) {
    for (const [appId, scope] of Object.entries(grants.connectedAppScopes)) {
      if (!grantedApps.includes(appId)) {
        return yield* new BotOperationError({
          message: `Connected app ${appId} is outside the caller's bot grants. Grant it in the Bots UI.`,
        });
      }
      if (scope === "write" && creator?.connectedAppScopes?.[appId] !== "write") {
        return yield* new BotOperationError({
          message: `Write scope for connected app ${appId} is outside the caller's bot grants. Grant it in the Bots UI.`,
        });
      }
    }
  }
  if (grants.browserProfileId != null && grants.browserProfileId !== creator?.browserProfileId) {
    return yield* new BotOperationError({
      message:
        "The requested browser profile is outside the caller's bot grants. Assign it in the Bots UI.",
    });
  }
  if (
    grants.defaultRuntimeMode != null &&
    isRuntimeModeAbove(grants.defaultRuntimeMode, caller.runtimeMode)
  ) {
    return yield* new BotOperationError({
      message: "The bot's default runtime mode cannot exceed the calling thread's mode.",
    });
  }
});
