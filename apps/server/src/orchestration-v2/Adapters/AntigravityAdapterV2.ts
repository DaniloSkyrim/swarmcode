import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ANTIGRAVITY_ORCHESTRATOR_MODEL,
  ANTIGRAVITY_ORCHESTRATOR_OWNED_OPTION_IDS,
  isAntigravityLegacyOrchestratorModel,
  isAntigravityOrchestratorModel,
  ProviderDriverKind,
  ProviderInstanceId,
  type AntigravityOrchestratorSettings,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2SessionPrefixProfile,
  type ProviderSetupError,
  type ThreadId,
  type ThreadTokenUsageSnapshot,
} from "@t3tools/contracts";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as EffectAcpErrors from "effect-acp/errors";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { t3AcpStaticSystemPrompt } from "@t3tools/provider-core/server/orchestrationInstructions";
import {
  buildRuntimeInstructions,
  PULL_REQUEST_LINKING_INSTRUCTIONS,
} from "@t3tools/provider-core/server/runtimeInstructions";
import * as ProjectionStore from "../ProjectionStore.ts";
import {
  appendAntigravitySessionInstructions,
  extractAntigravityElicitationForm,
} from "../../agy/antigravityElicitation.ts";
import type { AntigravityAuth } from "../../provider/AntigravityAuth.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  antigravityAppendsSystemPrompt,
  antigravityPermissionDisposition,
  antigravityPermissionMode,
  antigravityRuntimeModeForSessionMode,
  antigravitySteersWithPrompt,
  applyAntigravityAcpModelSelection,
  buildAntigravityPrompt,
  type AntigravityAcpRuntimeInput,
  waitForAntigravityProfileMcpServers,
} from "../../provider/acp/AntigravityAcpSupport.ts";
import {
  ANTIGRAVITY_SUBAGENT_BATCH_TITLE,
  antigravitySubagentLaunches,
  describeAntigravitySubagentLaunches,
  readAntigravityChildrenAtWork,
  readAntigravityDetachedChildrenAtWork,
  readAntigravityExecutedModel,
  readAntigravityPendingReply,
  readAntigravitySubagentTranscript,
} from "../../provider/acp/AntigravityChildWork.ts";
import { readAntigravityClientTextFile } from "../../provider/acp/AntigravityClientFiles.ts";
import { watchAntigravityPromptOutcome } from "../../provider/acp/AntigravityTurnOutcome.ts";
import {
  antigravityApprovalOptions,
  antigravitySwarmAddChildSessionId,
  antigravitySwarmAddModel,
  antigravityToolMayChangeOutlivingSubagents,
  antigravityToolOutlivesPrompt,
  antigravityCommandOutlivesPrompt,
  antigravitySubagentOutput,
  classifyAntigravitySubagentToolCall,
  createAntigravityPromptSteerBoundary,
  extractAntigravityElicitationForm as extractUpstreamAntigravityElicitationForm,
  extractAntigravityUserInputQuestion,
  makeAntigravityReadRepair,
  makeAntigravityUpdateStepsPlans,
  makeAntigravityUserInputResponse,
  normalizeAntigravityToolCall,
} from "../../provider/acp/AntigravityProtocol.ts";
import {
  ANTIGRAVITY_ORCHESTRATOR_SYSTEM_PROMPT,
  applyAntigravityModelAndEffort,
  resolveAntigravityOrchestratorRuntimePair,
  wrapAntigravityOrchestratorRuntime,
  type AntigravityOrchestratorController,
} from "../../provider/acp/AntigravityOrchestratorRuntime.ts";
import { isAntigravitySignInRequiredError } from "../../provider/antigravityAuthSupport.ts";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
  type AcpSessionSystemPromptState,
} from "@t3tools/provider-acp/server/adapter";

const ANTIGRAVITY_PROVIDER = ProviderDriverKind.make("antigravity");
// Closing antigravity-acp triggers a cold Language Server restart (and a spurious
// "server restart" notice on session/resume), so keep warm sessions longer while LRU bounds RAM.
const ANTIGRAVITY_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

const AntigravityProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
    supportsRuntimeModeSwitchInSession: true,
  },
  tools: {
    ...AcpProviderCapabilitiesV2.tools,
    supportsMcpTools: true,
    supportsBackgroundWait: true,
  },
  subagents: {
    ...AcpProviderCapabilitiesV2.subagents,
    supportsSubagents: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

/** Thread variables reach the driver here; `makeAntigravityAcpRuntime` never reads them. */
export type AntigravityAdapterV2RuntimeInput = Omit<
  AntigravityAcpRuntimeInput,
  "spawn" | "childProcessSpawner"
> & { readonly processEnvironment?: NodeJS.ProcessEnv };

export interface AntigravityAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly selfInvocation: SelfInvocation;
  readonly makeRuntime: (
    input: AntigravityAdapterV2RuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError | ProviderSetupError,
    Scope.Scope
  >;
  readonly withProcess: AntigravityAuth["withProcess"];
  readonly defaultModel: Effect.Effect<string | undefined>;
  readonly supportsNativeGoals?: Effect.Effect<boolean>;
  readonly onSessionStarted?: (
    started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    cwd: string,
    session?: { readonly resumed: boolean },
  ) => Effect.Effect<void>;
  readonly onSessionEvent?: AcpAdapterV2Flavor["onSessionEvent"];
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
  readonly continuationRequests?: Parameters<typeof makeAcpAdapterV2>[0]["continuationRequests"];
  /** The agent's GEMINI_HOME. Its session logs show turns that ended on an upstream error. */
  readonly profileDirectory?: string;
  readonly orchestratorDefaults?: AntigravityOrchestratorSettings;
  readonly maxContextWindow?: number | undefined;
  readonly autoCompactWindow?: number | undefined;
}

export function normalizeAntigravityContextUsage(
  usage: ThreadTokenUsageSnapshot,
  limits: {
    readonly maxContextWindow?: number | undefined;
    readonly autoCompactWindow?: number | undefined;
  },
): ThreadTokenUsageSnapshot {
  const maxContextWindow =
    limits.maxContextWindow !== undefined && limits.maxContextWindow > 0
      ? limits.maxContextWindow
      : undefined;
  const autoCompactWindow =
    limits.autoCompactWindow !== undefined && limits.autoCompactWindow > 0
      ? limits.autoCompactWindow
      : undefined;

  const effectiveMaxTokens =
    maxContextWindow !== undefined
      ? usage.maxTokens !== undefined && usage.maxTokens > 0
        ? Math.min(usage.maxTokens, maxContextWindow)
        : maxContextWindow
      : usage.maxTokens;

  const effectiveAutoCompactThreshold =
    autoCompactWindow !== undefined &&
    (effectiveMaxTokens === undefined || autoCompactWindow < effectiveMaxTokens)
      ? autoCompactWindow
      : undefined;

  const {
    maxTokens: _prevMaxTokens,
    autoCompactThreshold: _prevAutoCompactThreshold,
    compactsAutomatically: _prevCompactsAutomatically,
    ...rest
  } = usage;

  return {
    ...rest,
    ...(effectiveMaxTokens !== undefined && effectiveMaxTokens > 0
      ? { maxTokens: effectiveMaxTokens }
      : {}),
    ...(effectiveAutoCompactThreshold !== undefined
      ? {
          autoCompactThreshold: effectiveAutoCompactThreshold,
          compactsAutomatically: true,
        }
      : {}),
  };
}

/**
 * Native subagent tools report no child session ids, so children stay read-only.
 * Only permission prompts carry the launch; NativeChildWorkQuery matches their ids by this text.
 */
const extractAntigravitySubagentUpdate: NonNullable<AcpAdapterV2Flavor["extractSubagentUpdate"]> = (
  toolCall,
) => {
  if (classifyAntigravitySubagentToolCall(toolCall) !== "subagent") {
    return undefined;
  }
  const status =
    toolCall.status === "failed" ? "failed" : toolCall.status === "pending" ? "pending" : "running";
  const launches = antigravitySubagentLaunches(toolCall.data.rawInput);
  const launch = launches === undefined ? undefined : describeAntigravitySubagentLaunches(launches);
  return {
    nativeTaskId: toolCall.toolCallId,
    prompt:
      launch?.prompt ??
      antigravitySubagentOutput(toolCall) ??
      toolCall.detail ??
      toolCall.title ??
      ANTIGRAVITY_SUBAGENT_BATCH_TITLE,
    title: launch?.title ?? ANTIGRAVITY_SUBAGENT_BATCH_TITLE,
    model: antigravitySwarmAddModel(toolCall),
    status,
    childSessionId: antigravitySwarmAddChildSessionId(toolCall),
    result: status === "failed" ? (antigravitySubagentOutput(toolCall) ?? null) : null,
  };
};

interface AntigravityFlavorServices {
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly host: ProviderHost.ProviderHost["Service"];
}

export function makeAntigravityAcpAdapterFlavor(
  options: AntigravityAdapterV2Options & AntigravityFlavorServices,
): AcpAdapterV2Flavor {
  const { profileDirectory } = options;
  const maxContextWindow =
    options.maxContextWindow !== undefined && options.maxContextWindow > 0
      ? options.maxContextWindow
      : undefined;
  const autoCompactWindow =
    options.autoCompactWindow !== undefined && options.autoCompactWindow > 0
      ? options.autoCompactWindow
      : undefined;
  const orchestratorControllers = new WeakMap<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    AntigravityOrchestratorController
  >();
  const sessionSystemPromptStates = new WeakMap<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    NonNullable<AcpSessionSystemPromptState["staticInstructions"]>
  >();
  const swarmMemberByThreadId = new Map<ThreadId, boolean>();
  const rememberSwarmMember = (threadId: ThreadId, value: boolean) => {
    swarmMemberByThreadId.delete(threadId);
    swarmMemberByThreadId.set(threadId, value);
    if (swarmMemberByThreadId.size > 512) {
      const oldest = swarmMemberByThreadId.keys().next().value;
      if (oldest !== undefined) swarmMemberByThreadId.delete(oldest);
    }
  };
  const antigravityClientFileRoots = (cwd: string | null, extraRoots: ReadonlyArray<string>) => [
    ...(cwd === null ? [] : [cwd]),
    ...extraRoots,
    options.host.paths.attachmentsDir,
  ];
  const latestPrefixProfile = (
    activeProviderThreadId: string | null,
    providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>,
  ): OrchestrationV2SessionPrefixProfile | undefined => {
    if (activeProviderThreadId !== null) {
      const active = providerThreads.find((pt) => pt.id === activeProviderThreadId);
      if (active?.nativeMetadata?.sessionPrefixProfile !== undefined) {
        return active.nativeMetadata.sessionPrefixProfile;
      }
    }
    for (let index = providerThreads.length - 1; index >= 0; index -= 1) {
      const profile = providerThreads[index]?.nativeMetadata?.sessionPrefixProfile;
      if (profile !== undefined) return profile;
    }
    return undefined;
  };
  const resolveThreadPrefixProfile = Effect.fn("AntigravityAdapterV2.resolveThreadPrefixProfile")(
    function* (
      threadId: ThreadId,
      projectionStore: ProjectionStore.ProjectionStoreV2Shape,
    ): Effect.fn.Return<{
      readonly profile: OrchestrationV2SessionPrefixProfile | undefined;
      readonly fallbackIsSwarmMember: boolean | undefined;
      readonly isOrchestratorModel: boolean;
    }> {
      if (typeof projectionStore.getThreadRecords !== "function") {
        return {
          profile: undefined,
          fallbackIsSwarmMember: undefined,
          isOrchestratorModel: false,
        };
      }
      const records = yield* projectionStore
        .getThreadRecords(threadId, ["providerThreads"])
        .pipe(Effect.orElseSucceed(() => undefined));
      if (records === undefined) {
        return {
          profile: undefined,
          fallbackIsSwarmMember: undefined,
          isOrchestratorModel: false,
        };
      }
      const threadModel = records.thread.modelSelection?.model;
      const isOrchestratorModel =
        threadModel !== undefined &&
        (isAntigravityOrchestratorModel(threadModel) ||
          isAntigravityLegacyOrchestratorModel(threadModel));
      const ownProfile = latestPrefixProfile(
        records.thread.activeProviderThreadId,
        records.providerThreads,
      );
      if (ownProfile !== undefined) {
        return {
          profile: ownProfile,
          fallbackIsSwarmMember: ownProfile.isSwarmMember,
          isOrchestratorModel,
        };
      }
      const forkSourceThreadId =
        records.thread.forkedFrom?.type === "run"
          ? records.thread.forkedFrom.threadId
          : records.thread.lineage.relationshipToParent === "fork"
            ? (records.thread.lineage.parentThreadId ?? undefined)
            : undefined;
      if (forkSourceThreadId !== undefined) {
        const sourceRecords = yield* projectionStore
          .getThreadRecords(forkSourceThreadId, ["providerThreads"])
          .pipe(Effect.orElseSucceed(() => undefined));
        if (sourceRecords !== undefined) {
          const inheritedProfile = latestPrefixProfile(
            sourceRecords.thread.activeProviderThreadId,
            sourceRecords.providerThreads,
          );
          if (inheritedProfile !== undefined) {
            return {
              profile: inheritedProfile,
              fallbackIsSwarmMember: inheritedProfile.isSwarmMember,
              isOrchestratorModel,
            };
          }
          // Legacy pre-profile fork source: match the source thread's swarm-member role so
          // `fork:"coordinator"` never diverges from the coordinator's system prompt.
          return {
            profile: undefined,
            fallbackIsSwarmMember: sourceRecords.thread.lineage.swarmMember === true,
            isOrchestratorModel,
          };
        }
      }
      return {
        profile: undefined,
        fallbackIsSwarmMember: records.thread.lineage.swarmMember === true,
        isOrchestratorModel,
      };
    },
  );
  const makeRuntime = Effect.fn("AntigravityAdapterV2.makeRuntime")(
    function* (input: AcpAdapterV2RuntimeInput) {
      const scope = yield* Scope.fork(yield* Effect.scope);
      const spawnedAt = yield* Clock.currentTimeMillis;
      const projectionStore = Option.getOrUndefined(
        yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2),
      );
      const resolvedPrefix =
        input.threadId != null && projectionStore !== undefined
          ? yield* resolveThreadPrefixProfile(input.threadId, projectionStore)
          : undefined;
      const inheritedProfile = resolvedPrefix?.profile;
      let isSwarmMember: boolean;
      if (inheritedProfile !== undefined) {
        isSwarmMember = inheritedProfile.isSwarmMember;
        if (input.threadId != null) rememberSwarmMember(input.threadId, isSwarmMember);
      } else if (input.isSwarmMember !== undefined) {
        isSwarmMember = input.isSwarmMember;
        if (input.threadId != null) rememberSwarmMember(input.threadId, isSwarmMember);
      } else if (resolvedPrefix?.fallbackIsSwarmMember !== undefined) {
        isSwarmMember = resolvedPrefix.fallbackIsSwarmMember;
        if (input.threadId != null) rememberSwarmMember(input.threadId, isSwarmMember);
      } else if (input.threadId != null && projectionStore !== undefined) {
        isSwarmMember = yield* projectionStore.findThread(input.threadId).pipe(
          Effect.map((thread) => thread?.lineage.swarmMember === true),
          Effect.orElseSucceed(() => swarmMemberByThreadId.get(input.threadId!) ?? false),
        );
        rememberSwarmMember(input.threadId, isSwarmMember);
      } else if (input.threadId != null) {
        isSwarmMember = swarmMemberByThreadId.get(input.threadId) ?? false;
      } else {
        isSwarmMember = false;
      }
      const hasT3Mcp =
        inheritedProfile !== undefined ? inheritedProfile.hasT3Mcp : input.hasT3Mcp === true;
      const hasDeviceTools =
        inheritedProfile !== undefined
          ? inheritedProfile.hasDeviceTools
          : input.hasDeviceTools === true;
      const toolExposure =
        inheritedProfile !== undefined
          ? (inheritedProfile.toolExposure ?? "deferred-proxy")
          : (input.toolExposure ?? "deferred-proxy");
      const staticRuntimeInfo = buildRuntimeInstructions({
        harness: "Antigravity",
        pullRequestLinking: false,
      });
      const staticInstructions = t3AcpStaticSystemPrompt({
        hasT3Mcp,
        hasDeviceTools,
        toolExposure,
        isSwarmMember,
        mcpOverHttp: true,
      });
      const executorPromptBase = [
        staticRuntimeInfo,
        ...(isSwarmMember ? [] : [PULL_REQUEST_LINKING_INSTRUCTIONS]),
        ...(staticInstructions === undefined ? [] : [staticInstructions]),
      ].join("\n\n");
      const systemPromptCarriesOrchestratorRules = resolvedPrefix?.isOrchestratorModel === true;
      const sessionPromptBase = systemPromptCarriesOrchestratorRules
        ? `${executorPromptBase}\n\n${ANTIGRAVITY_ORCHESTRATOR_SYSTEM_PROMPT}`
        : executorPromptBase;
      let profileMcpChecked = profileDirectory === undefined;
      let stopProfileMcpWait: Deferred.Deferred<void> | undefined;
      let profileMcpWaitFiber: Fiber.Fiber<void> | undefined;
      const runtime = yield* options
        .withProcess(
          Scope.close(scope, Exit.void),
          options.makeRuntime({
            ...input,
            clientFileReads: true,
            sessionSystemPromptAppend: appendAntigravitySessionInstructions(sessionPromptBase),
          }),
        )
        .pipe(Effect.provideService(Scope.Scope, scope));
      const effectiveSpawnedAt = runtime.spawnedAt ?? spawnedAt;
      const startProfileMcpWait = () => {
        if (
          profileMcpChecked ||
          profileDirectory === undefined ||
          profileMcpWaitFiber !== undefined
        ) {
          return Effect.void;
        }
        return waitForAntigravityProfileMcpServers(profileDirectory, effectiveSpawnedAt).pipe(
          Effect.provideService(FileSystem.FileSystem, options.fileSystem),
          Effect.provideService(Path.Path, options.path),
          Effect.tap(() => Effect.sync(() => (profileMcpChecked = true))),
          Effect.ignore,
          Effect.forkIn(scope),
          Effect.tap((fiber) => Effect.sync(() => (profileMcpWaitFiber = fiber))),
          Effect.asVoid,
        );
      };
      // Repair keeps state across updates, so each runtime must have one session-update handler.
      const reads = makeAntigravityReadRepair();
      const plans = makeAntigravityUpdateStepsPlans();
      // Served reads are reported from the read handler, so they take turns with agent updates.
      const updates = yield* Semaphore.make(1);
      let projectUpdate: Parameters<typeof runtime.handleSessionUpdate>[0] | undefined;
      const baseRuntime = {
        ...runtime,
        handleReadTextFile: (handler) =>
          runtime.handleReadTextFile((request, context) =>
            handler(request, context).pipe(
              Effect.onExit((exit) => {
                const served = reads.attempted(request.path, Exit.isSuccess(exit));
                if (served === undefined || projectUpdate === undefined) return Effect.void;
                return updates
                  .withPermit(
                    projectUpdate({
                      sessionId: served.sessionId,
                      update: {
                        sessionUpdate: "tool_call_update",
                        toolCallId: served.toolCallId,
                        status: "completed",
                      },
                    }),
                  )
                  .pipe(Effect.ignore);
              }),
            ),
          ),
        prompt: Effect.fn("AntigravityAdapterV2.prompt")(function* (
          payload: Parameters<typeof runtime.prompt>[0],
          promptOptions?: Parameters<typeof runtime.prompt>[1],
        ) {
          if (!profileMcpChecked && profileDirectory !== undefined) {
            const stopped = yield* Deferred.make<void>();
            stopProfileMcpWait = stopped;
            const waitEffect =
              profileMcpWaitFiber !== undefined
                ? Fiber.join(profileMcpWaitFiber)
                : waitForAntigravityProfileMcpServers(profileDirectory, effectiveSpawnedAt).pipe(
                    Effect.provideService(FileSystem.FileSystem, options.fileSystem),
                    Effect.provideService(Path.Path, options.path),
                  );
            const ready = yield* waitEffect.pipe(
              Effect.as(true),
              Effect.raceFirst(Deferred.await(stopped).pipe(Effect.as(false))),
              Effect.ensuring(Effect.sync(() => (stopProfileMcpWait = undefined))),
            );
            if (!ready) {
              // Stop came before the prompt reached agy, so its cancel had nothing to target.
              if (promptOptions?.dispatched) {
                yield* Deferred.succeed(promptOptions.dispatched, undefined);
              }
              return { stopReason: "cancelled" as const };
            }
            profileMcpChecked = true;
          }
          reads.reset();
          return yield* runtime.prompt(payload, promptOptions);
        }),
        cancel: Effect.suspend(() =>
          stopProfileMcpWait === undefined
            ? Effect.void
            : Deferred.succeed(stopProfileMcpWait, undefined),
        ).pipe(Effect.andThen(runtime.cancel)),
        handleSessionUpdate: (handler) => {
          projectUpdate = handler;
          return runtime.handleSessionUpdate((notification) => {
            const update = plans(reads.repair(notification));
            return update === undefined ? Effect.void : updates.withPermit(handler(update));
          });
        },
        start: () =>
          startProfileMcpWait().pipe(
            Effect.andThen(runtime.start()),
            Effect.tap(
              (started) =>
                options.onSessionStarted?.(started, input.cwd, {
                  resumed:
                    input.resumeSessionId !== undefined &&
                    started.sessionId === input.resumeSessionId,
                }) ?? Effect.void,
            ),
          ),
      } satisfies typeof runtime;
      const { resumeSessionId: _omitExecutorResumeSessionId, ...executorBaseInput } = input;
      const orchestrated = wrapAntigravityOrchestratorRuntime(baseRuntime, {
        initialPlanOnly: input.runtimePolicy?.interactionMode === "plan",
        systemPromptCarriesOrchestratorRules,
        enforcePlanModeViaInterceptors: true,
        createExecutorRuntime: () =>
          options
            .makeRuntime({
              ...executorBaseInput,
              clientFileReads: true,
              sessionSystemPromptAppend: appendAntigravitySessionInstructions(executorPromptBase),
            })
            .pipe(
              Effect.mapError((cause): EffectAcpErrors.AcpError =>
                cause._tag === "ProviderSetupError"
                  ? new EffectAcpErrors.AcpTransportError({ detail: cause.detail, cause })
                  : cause,
              ),
            ),
      });
      orchestratorControllers.set(orchestrated.runtime, orchestrated.controller);
      sessionSystemPromptStates.set(orchestrated.runtime, {
        hasT3Mcp,
        hasDeviceTools,
        toolExposure,
        isSwarmMember,
      });
      return orchestrated.runtime;
    },
    Effect.provideService(SecureRandom.SecureRandom, options.random),
    Effect.mapError((cause): EffectAcpErrors.AcpError =>
      cause._tag === "ProviderSetupError"
        ? new EffectAcpErrors.AcpTransportError({ detail: cause.detail, cause })
        : cause,
    ),
  );

  return {
    driver: ANTIGRAVITY_PROVIDER,
    runtimeHarness: "Antigravity",
    capabilities: AntigravityProviderCapabilitiesV2,
    supportsNativeGoals: options.supportsNativeGoals ?? Effect.succeed(false),
    // Agents that advertise HTTP MCP skip the stdio bridge process; others keep stdio.
    mcpOverHttp: true,
    // Antigravity ACP accepts HTTP MCP servers in session/new even without advertising mcpCapabilities.http,
    // allowing per-thread T3_ACP_MCP_* env vars to be omitted from spawned processEnvironment for standby reuse.
    acceptsUnadvertisedHttpMcp: true,
    // Antigravity freezes its toolbox per turn, so optional T3 tools run through `tool_call`.
    deferMcpTools: "proxy",
    // Keep native ACP mode pinned across plan <-> default transitions; enforce read-only via interceptors.
    enforcePlanModeViaInterceptors: true,
    sessionCarriesPullRequestLinking: antigravityAppendsSystemPrompt,
    sessionSystemPromptState: (runtime, initializeResult) => {
      if (!antigravityAppendsSystemPrompt(initializeResult)) return undefined;
      const staticInstructions = sessionSystemPromptStates.get(runtime);
      if (staticInstructions === undefined) return undefined;
      return {
        carriesPullRequestLinking: !staticInstructions.isSwarmMember,
        carriesStaticRuntimeInfo: true,
        staticInstructions,
      };
    },
    makeRuntime,
    buildAttachmentPrompt: ({ text, attachments, resolveAttachmentPath, promptCapabilities }) =>
      buildAntigravityPrompt({
        input: text,
        attachments,
        resolveAttachmentPath,
        promptCapabilities,
      }).pipe(
        Effect.map((blocks) => (text.trim() ? blocks.slice(1) : blocks)),
        Effect.provideService(FileSystem.FileSystem, options.fileSystem),
        Effect.provideService(Path.Path, options.path),
      ),
    // Loading history replays tool calls; resume avoids replay.
    preferResumeSession: true,
    subagentsIdleOnTurnCompletion: true,
    // A finished background command or timer wakes the agent with no prompt open: it streams a
    // reply and asks for permissions, and no prompt response ever ends that reply.
    enablePostSettleContinuation: true,
    deferFinalizeForBackgroundWork: true,
    wakeOnDetachedRequest: true,
    replyEndsWithUsageUpdate: true,
    toolOutlivesPrompt: antigravityToolOutlivesPrompt,
    // agy sometimes loses the terminal update or wake for a background command, which would
    // hold the turn in Working forever. 30 minutes still leaves long commands room.
    postSettleCommandHold: {
      timeout: "30 minutes",
      isCommand: antigravityCommandOutlivesPrompt,
    },
    // session/cancel ends the agent's running commands, so only Stop sends it once the prompt
    // has ended. A message sent while a command runs leaves the command alone.
    preserveRuntimeOnSettledInterrupt: true,
    // `agy acp` reads a prompt sent mid-turn as a steer; cancel-and-restart killed its subagents.
    steersWithPrompt: antigravitySteersWithPrompt,
    promptSteerBoundary: createAntigravityPromptSteerBoundary,
    ...(options.onSessionEvent === undefined ? {} : { onSessionEvent: options.onSessionEvent }),
    ownedModelOptionIds: [...ANTIGRAVITY_ORCHESTRATOR_OWNED_OPTION_IDS],
    applyModelSelection: Effect.fn("AntigravityAdapterV2.applyModelSelection")(function* ({
      runtime,
      modelSelection,
    }) {
      const controller = orchestratorControllers.get(runtime);
      if (
        isAntigravityOrchestratorModel(modelSelection.model) ||
        isAntigravityLegacyOrchestratorModel(modelSelection.model)
      ) {
        const configOptions = yield* runtime.getConfigOptions;
        const pair = yield* resolveAntigravityOrchestratorRuntimePair({
          configOptions,
          modelSelection,
          ...(options.orchestratorDefaults ? { defaults: options.orchestratorDefaults } : {}),
        });
        controller?.setPair(pair);
        yield* applyAntigravityModelAndEffort({
          runtime,
          model: pair.plannerModel,
          effort: pair.plannerEffort,
        });
        return ANTIGRAVITY_ORCHESTRATOR_MODEL;
      }
      controller?.setPair(null);
      const defaultModel = yield* options.defaultModel;
      return yield* applyAntigravityAcpModelSelection({
        runtime,
        model:
          modelSelection.model === ANTIGRAVITY_DEFAULT_MODEL ? undefined : modelSelection.model,
        defaultModel,
        mapError: (cause) => cause,
      });
    }),
    sessionModeForPolicy: (policy) => antigravityPermissionMode(policy.runtimeMode),
    runtimeModeForSessionMode: antigravityRuntimeModeForSessionMode,
    clientFileSystem: {
      readTextFile: (request, cwd, extraRoots) =>
        readAntigravityClientTextFile({
          fileSystem: options.fileSystem,
          path: options.path,
          cwd,
          allowedRoots: antigravityClientFileRoots(cwd, extraRoots),
          request,
        }),
    },
    permissionDisposition: antigravityPermissionDisposition,
    approvalOptions: antigravityApprovalOptions,
    extractPermissionQuestion: (request) => {
      const question = extractAntigravityUserInputQuestion(request);
      if (question === undefined) return undefined;
      return {
        question,
        respond: (answers) => makeAntigravityUserInputResponse(request, answers),
      };
    },
    extractElicitationForm: (request) =>
      extractAntigravityElicitationForm(request) ??
      extractUpstreamAntigravityElicitationForm(request),
    normalizeToolCall: (toolCall) => {
      const normalized = normalizeAntigravityToolCall(toolCall);
      // Native Antigravity swarm tools share names with T3 MCP board tools; align `data.title`
      // after normalization tags `meta.antigravity.swarm` so `extractMcpToolCallIdentity` does
      // not misclassify them as MCP calls and skip outliving-subagent reconciliation.
      const meta = Predicate.isObject(normalized.data.meta) ? normalized.data.meta : undefined;
      const agyMeta = Predicate.isObject(meta?.antigravity) ? meta.antigravity : undefined;
      if (
        meta?.is_mcp_tool_call !== true &&
        Predicate.isObject(agyMeta?.swarm) &&
        normalized.title !== undefined &&
        normalized.data.title !== normalized.title
      ) {
        return {
          ...normalized,
          data: {
            ...normalized.data,
            title: normalized.title,
          },
        };
      }
      return normalized;
    },
    extractSubagentUpdate: extractAntigravitySubagentUpdate,
    supportsImagePrompts: true,
    compactViaAdvertisedCommand: true,
    requiresSignIn: isAntigravitySignInRequiredError,
    checksVersionAtHandshake: true,
    // Antigravity can leave a prompt open without updates; approvals pause indefinitely while
    // silent open tools/subagents get a bounded 30-minute ceiling matching postSettleCommandHold.
    idleTimeoutMs: ANTIGRAVITY_IDLE_TIMEOUT_MS,
    promptInactivityTimeout: "15 minutes",
    promptToolInactivityTimeout: "30 minutes",
    reportsPerTurnPromptUsage: true,
    geminiPromptUsage: true,
    ...(maxContextWindow === undefined
      ? {}
      : {
          getModelContextWindow: () => maxContextWindow,
        }),
    normalizeContextUsage: (usage) =>
      normalizeAntigravityContextUsage(usage, {
        maxContextWindow,
        autoCompactWindow,
      }),
    ...(profileDirectory === undefined
      ? {}
      : {
          watchPromptOutcome: (sessionId, turnStart) =>
            watchAntigravityPromptOutcome(profileDirectory, sessionId, turnStart),
          subagentsOutlivingPrompt: ({ sessionId, nativeTaskIds, childSessionIds }) =>
            readAntigravityChildrenAtWork({
              profileDirectory,
              rootSessionId: sessionId,
              toolCallIds: nativeTaskIds,
              ...(childSessionIds === undefined ? {} : { childSessionIds }),
            }),
          toolMayChangeOutlivingSubagents: antigravityToolMayChangeOutlivingSubagents,
          outlivingSubagentsAtWork: ({ sessionId, excludeChildSessionIds }) =>
            readAntigravityDetachedChildrenAtWork({
              profileDirectory,
              rootSessionId: sessionId,
              ...(excludeChildSessionIds === undefined ? {} : { excludeChildSessionIds }),
            }),
          readSubagentTranscript: ({
            sessionId,
            nativeTaskId,
            childSessionId,
            launch,
            siblings,
            finalize,
          }) =>
            readAntigravitySubagentTranscript({
              profileDirectory,
              rootSessionId: sessionId,
              nativeTaskId,
              childSessionId,
              launch,
              siblings,
              finalize,
            }),
          hasPendingReply: (sessionId: string) =>
            readAntigravityPendingReply({
              profileDirectory,
              sessionId,
            }),
          executedModel: (sessionId: string) =>
            readAntigravityExecutedModel({ profileDirectory, sessionId }),
        }),
  };
}

export const makeAntigravityAdapterV2 = Effect.fn("makeAntigravityAdapterV2")(function* (
  options: AntigravityAdapterV2Options,
) {
  const services: AntigravityFlavorServices = {
    random: yield* SecureRandom.SecureRandom,
    fileSystem: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
    host: yield* ProviderHost.ProviderHost,
  };
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeAntigravityAcpAdapterFlavor({ ...options, ...services }),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
  });
});
