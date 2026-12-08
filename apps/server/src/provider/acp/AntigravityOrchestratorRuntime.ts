import {
  ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS,
  DEFAULT_ANTIGRAVITY_ORCHESTRATOR_SETTINGS,
  isAntigravityOrchestratorExecutorModel,
  isAntigravityOrchestratorPlannerModel,
  legacyAntigravityOrchestratorPlannerModel,
  normalizeAntigravityThinkingLevel,
  type AntigravityOrchestratorSettings,
  type ModelSelection,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { antigravityModelOptions, antigravityThinkingConfig } from "./AntigravityAcpSupport.ts";

const HANDOFF_OPEN_TAG = "<t3_orchestrator_handoff";
const HANDOFF_CLOSE_TAG = "</t3_orchestrator_handoff>";
const HANDOFF_ATTR_RE = /action\s*=\s*"(execute|replan)"/i;
const MAX_REPLAN_CYCLES = 1;

const MODEL_LABELS: Readonly<Record<string, string>> = {
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
};

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra",
};

const FILE_MUTATION_TITLE_RE = /\b(write|edit|patch|replace|create|delete|remove|rename|move)\b/i;

const EDIT_OR_COMMAND_TITLE_RE =
  /\b(write|edit|patch|replace|create|delete|remove|rename|move|run|exec|shell|command|terminal)\b/i;

const ANTIGRAVITY_MCP_TITLE_RE = /^(Run mcp_|MCP Tool )/i;

export interface ParsedOrchestratorHandoff {
  readonly action: "execute" | "replan";
  readonly summary: string;
}

/**
 * Strips `<t3_orchestrator_handoff ...>...</t3_orchestrator_handoff>` from streamed
 * planner chunks across arbitrary chunk boundaries so internal protocol tags never reach chat.
 */
export class HandoffStreamFilter {
  private pending = "";
  private capturing = false;
  private captured = "";
  private parsed: ParsedOrchestratorHandoff | undefined;

  push(chunk: string): string {
    if (!chunk) return "";
    let visible = "";
    let data = this.pending + chunk;
    this.pending = "";

    while (data.length > 0) {
      if (this.capturing) {
        const closeIndex = data.indexOf(HANDOFF_CLOSE_TAG);
        if (closeIndex !== -1) {
          this.captured += data.slice(0, closeIndex + HANDOFF_CLOSE_TAG.length);
          this.parseCaptured();
          this.capturing = false;
          this.captured = "";
          data = data.slice(closeIndex + HANDOFF_CLOSE_TAG.length);
          continue;
        }
        const safeSplit = Math.max(0, data.length - (HANDOFF_CLOSE_TAG.length - 1));
        this.captured += data.slice(0, safeSplit);
        this.pending = data.slice(safeSplit);
        break;
      }

      const openIndex = data.indexOf(HANDOFF_OPEN_TAG);
      if (openIndex !== -1) {
        visible += data.slice(0, openIndex);
        this.capturing = true;
        this.captured = "";
        data = data.slice(openIndex);
        continue;
      }

      const partialLength = longestSuffixPrefixMatch(data, HANDOFF_OPEN_TAG);
      if (partialLength > 0) {
        visible += data.slice(0, data.length - partialLength);
        this.pending = data.slice(data.length - partialLength);
      } else {
        visible += data;
      }
      break;
    }

    return visible;
  }

  flush(): { readonly visible: string; readonly handoff: ParsedOrchestratorHandoff | undefined } {
    if (this.capturing) {
      this.captured += this.pending;
      this.pending = "";
      this.parseCaptured();
      this.capturing = false;
      this.captured = "";
      return { visible: "", handoff: this.parsed };
    }
    const remaining = this.pending;
    this.pending = "";
    return { visible: remaining, handoff: this.parsed };
  }

  private parseCaptured(): void {
    const startEnd = this.captured.indexOf(">");
    if (startEnd === -1) return;
    const header = this.captured.slice(0, startEnd + 1);
    const match = HANDOFF_ATTR_RE.exec(header);
    if (!match) return;
    const action = match[1]?.toLowerCase() === "replan" ? "replan" : "execute";
    const closeIndex = this.captured.lastIndexOf(HANDOFF_CLOSE_TAG);
    const body =
      closeIndex > startEnd
        ? this.captured.slice(startEnd + 1, closeIndex).trim()
        : this.captured.slice(startEnd + 1).trim();
    this.parsed = { action, summary: body };
  }
}

function longestSuffixPrefixMatch(text: string, prefix: string): number {
  const maxCheck = Math.min(text.length, prefix.length - 1);
  for (let len = maxCheck; len >= 1; len--) {
    if (text.endsWith(prefix.slice(0, len))) return len;
  }
  return 0;
}

function readSelectionStringOption(modelSelection: ModelSelection, id: string): string | undefined {
  const raw = modelSelection.options?.find((entry) => entry.id === id)?.value;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

export function resolveAntigravityOrchestratorRuntimePair(input: {
  readonly configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
  readonly modelSelection: ModelSelection;
  readonly defaults?: AntigravityOrchestratorSettings;
}): Effect.Effect<AntigravityOrchestratorSettings, EffectAcpErrors.AcpError> {
  const defaults = input.defaults ?? DEFAULT_ANTIGRAVITY_ORCHESTRATOR_SETTINGS;
  const available = new Set(
    antigravityModelOptions(input.configOptions).map((entry) => entry.value),
  );

  const optionPlanner = readSelectionStringOption(
    input.modelSelection,
    ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerModel,
  );
  const legacyPlanner = legacyAntigravityOrchestratorPlannerModel(input.modelSelection.model);
  const plannerModel =
    optionPlanner && isAntigravityOrchestratorPlannerModel(optionPlanner)
      ? optionPlanner
      : (legacyPlanner ?? defaults.plannerModel);

  const optionExecutor = readSelectionStringOption(
    input.modelSelection,
    ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorModel,
  );
  const executorModel =
    optionExecutor && isAntigravityOrchestratorExecutorModel(optionExecutor)
      ? optionExecutor
      : defaults.executorModel;

  if (available.size > 0 && !available.has(plannerModel)) {
    return Effect.fail(
      EffectAcpErrors.AcpRequestError.invalidParams(
        `Antigravity Orchestrator planner '${plannerModel}' is unavailable for this Google account.`,
      ),
    );
  }
  if (available.size > 0 && !available.has(executorModel)) {
    return Effect.fail(
      EffectAcpErrors.AcpRequestError.invalidParams(
        `Antigravity Orchestrator executor '${executorModel}' is unavailable for this Google account.`,
      ),
    );
  }

  const plannerEffort = normalizeAntigravityThinkingLevel(
    plannerModel,
    readSelectionStringOption(
      input.modelSelection,
      ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerEffort,
    ),
    defaults.plannerEffort,
  );
  const executorEffort = normalizeAntigravityThinkingLevel(
    executorModel,
    readSelectionStringOption(
      input.modelSelection,
      ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorEffort,
    ),
    defaults.executorEffort,
  );

  return Effect.succeed({
    plannerModel,
    plannerEffort,
    executorModel,
    executorEffort,
  });
}

function addOptionalNumber(
  left: number | null | undefined,
  right: number | null | undefined,
): number | undefined {
  if (typeof left === "number" && typeof right === "number") return left + right;
  if (typeof left === "number") return left;
  if (typeof right === "number") return right;
  return undefined;
}

function mergeAcpPromptUsage(
  left: EffectAcpSchema.PromptResponse["usage"],
  right: EffectAcpSchema.PromptResponse["usage"],
): EffectAcpSchema.PromptResponse["usage"] {
  if (!left) return right;
  if (!right) return left;
  const cachedReadTokens = addOptionalNumber(left.cachedReadTokens, right.cachedReadTokens);
  const cachedWriteTokens = addOptionalNumber(left.cachedWriteTokens, right.cachedWriteTokens);
  const thoughtTokens = addOptionalNumber(left.thoughtTokens, right.thoughtTokens);
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    ...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
    ...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
  };
}

function isWorkspaceFileMutationToolCall(toolCall: {
  readonly kind?: EffectAcpSchema.ToolKind | null | undefined;
  readonly title?: string | null | undefined;
}): boolean {
  if (toolCall.kind === "edit" || toolCall.kind === "delete" || toolCall.kind === "move") {
    return true;
  }
  // In Antigravity ACP, shell commands (e.g. git log, Invoke-RestMethod) and MCP tools arrive
  // with kind "execute". Blocking them with reject_once aborts the whole agy turn silently.
  if (toolCall.kind !== undefined && toolCall.kind !== null && toolCall.kind !== "other") {
    return false;
  }
  const title = toolCall.title ?? "";
  if (ANTIGRAVITY_MCP_TITLE_RE.test(title)) {
    return false;
  }
  return FILE_MUTATION_TITLE_RE.test(title);
}

function isMutatingToolCall(toolCall: {
  readonly kind?: EffectAcpSchema.ToolKind | null | undefined;
  readonly title?: string | null | undefined;
}): boolean {
  if (
    toolCall.kind === "edit" ||
    toolCall.kind === "delete" ||
    toolCall.kind === "move" ||
    toolCall.kind === "execute"
  ) {
    return true;
  }
  const title = toolCall.title ?? "";
  return EDIT_OR_COMMAND_TITLE_RE.test(title);
}

function isMutatingOrFailedToolUpdate(
  update: EffectAcpSchema.SessionNotification["update"],
): boolean {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
    return false;
  }
  if (update.status === "failed") return true;
  return isMutatingToolCall(update);
}

export const ANTIGRAVITY_ORCHESTRATOR_SYSTEM_PROMPT = [
  "[Swarmcode Orchestrator: Planning Phase]",
  "You are acting as the Orchestrator Planner. Do NOT edit, create, or delete workspace files during planning or review phases (read-only inspection, web/MCP lookups, and read-only commands are allowed).",
  "- If the user's request is a question, research, explanation, brainstorm, or read-only analysis that requires no workspace file edits: gather what you need and answer directly and completely. Do NOT emit a handoff block.",
  "- If the request requires creating, editing, or deleting workspace files, or running mutating builds/tests: inspect relevant files, present a concise concrete plan, and end your response with:",
  '<t3_orchestrator_handoff action="execute">',
  "Concise execution instructions for the Executor model.",
  "</t3_orchestrator_handoff>",
].join("\n");

function buildPlannerPhasePrompt(
  originalBlocks: ReadonlyArray<EffectAcpSchema.ContentBlock>,
  planOnly: boolean,
  instructionsAlreadyDelivered: boolean,
): ReadonlyArray<EffectAcpSchema.ContentBlock> {
  if (planOnly || instructionsAlreadyDelivered) return originalBlocks;
  return [...originalBlocks, { type: "text", text: ANTIGRAVITY_ORCHESTRATOR_SYSTEM_PROMPT }];
}

function buildExecutorPhasePrompt(handoffSummary: string, isReplanFix: boolean): string {
  const heading = isReplanFix
    ? "[Swarmcode Orchestrator: Execution Fix Pass]"
    : "[Swarmcode Orchestrator: Execution Phase]";
  const guidance = isReplanFix
    ? "Apply the specific fixes requested in the review above, re-run the relevant checks, and summarize what you fixed."
    : "Carry out the plan from the previous message completely and accurately. Run relevant verification checks/tests after making changes, and summarize what you changed and verified.";
  const notes = handoffSummary.trim() ? `\n\nHandoff instructions:\n${handoffSummary.trim()}` : "";
  return `${heading}\nYou are acting as the Orchestrator Executor. ${guidance}${notes}`;
}

function buildReviewPhasePrompt(isolatedExecutorSummary?: string): string {
  const summaryBlock = isolatedExecutorSummary?.trim()
    ? `\n\nExecutor summary (ran in isolated workspace session):\n${isolatedExecutorSummary.trim()}`
    : "";
  return (
    [
      "[Swarmcode Orchestrator: Review Phase]",
      "Review the Executor's changes and verification results against the user's original request and your plan.",
      "- If everything is complete, accurate, and verified: give a concise final summary to the user. Do NOT emit a handoff block.",
      "- Only if a concrete defect, missing requirement, or failing check remains: explain what must be fixed and end your response with:",
      '<t3_orchestrator_handoff action="replan">',
      "Specific fixes required from the Executor.",
      "</t3_orchestrator_handoff>",
    ].join("\n") + summaryBlock
  );
}

export const applyAntigravityModelAndEffort = Effect.fn("applyAntigravityModelAndEffort")(
  function* (input: {
    readonly runtime: Pick<
      AcpSessionRuntime.AcpSessionRuntime["Service"],
      "getConfigOptions" | "setModel" | "setConfigOption"
    >;
    readonly model: string;
    readonly effort: string;
  }): Effect.fn.Return<void, EffectAcpErrors.AcpError> {
    const initialConfigOptions = yield* input.runtime.getConfigOptions;
    const modelConfig = initialConfigOptions.find((option) => option.id === "model");
    const currentModel = modelConfig?.type === "select" ? modelConfig.currentValue : undefined;
    const modelChanged = currentModel !== input.model;
    if (modelChanged) {
      yield* input.runtime.setModel(input.model);
    }
    const configOptions = modelChanged
      ? yield* input.runtime.getConfigOptions
      : initialConfigOptions;
    const thinking = antigravityThinkingConfig(configOptions);
    if (!thinking) return;
    const advertised = thinking.options.flatMap((entry) =>
      "value" in entry ? [entry.value] : entry.options.map((choice) => choice.value),
    );
    const targetEffort = advertised.includes(input.effort)
      ? input.effort
      : input.effort === "xhigh" && advertised.includes("high")
        ? "high"
        : undefined;
    if (targetEffort && thinking.currentValue !== targetEffort) {
      yield* input.runtime.setConfigOption(thinking.id, targetEffort).pipe(
        Effect.catchTags({
          AcpRequestError: (error) => (error.code === -32602 ? Effect.void : Effect.fail(error)),
        }),
      );
    }
  },
);

const applySessionModeIfSupported = Effect.fn("applySessionModeIfSupported")(function* (
  runtime: Pick<AcpSessionRuntime.AcpSessionRuntime["Service"], "getModeState" | "setMode">,
  modeId: string,
) {
  const modeState = yield* runtime.getModeState;
  if (!modeState) return;
  if (modeState.currentModeId === modeId) return;
  if (!modeState.availableModes.some((mode) => mode.id === modeId)) return;
  yield* runtime.setMode(modeId).pipe(Effect.ignore);
});

export interface AntigravityOrchestratorController {
  readonly setPair: (pair: AntigravityOrchestratorSettings | null) => void;
  readonly getPair: () => AntigravityOrchestratorSettings | null;
  readonly setPlanOnly: (planOnly: boolean) => void;
  readonly isPlannerInstructionsDelivered: () => boolean;
  readonly setPlannerInstructionsDelivered: (delivered: boolean) => void;
}

export interface WrapAntigravityOrchestratorRuntimeOptions {
  readonly initialPlanOnly?: boolean;
  readonly systemPromptCarriesOrchestratorRules?: boolean;
  readonly initialPlannerInstructionsDelivered?: boolean;
  readonly onPlannerInstructionsDelivered?: () => void;
  readonly enforcePlanModeViaInterceptors?: boolean;
  /**
   * Optional factory for running cross-model Executor work in an isolated ephemeral ACP session
   * so the long-lived Planner session stays pinned to `(plannerModel, plannerEffort)` and keeps
   * its KV prefix cache warm (>=98% hit rate).
   */
  readonly createExecutorRuntime?: () => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    Scope.Scope
  >;
}

export function wrapAntigravityOrchestratorRuntime(
  runtime: AcpSessionRuntime.AcpSessionRuntime["Service"],
  options?: WrapAntigravityOrchestratorRuntimeOptions,
): {
  readonly runtime: AcpSessionRuntime.AcpSessionRuntime["Service"];
  readonly controller: AntigravityOrchestratorController;
} {
  let activePair: AntigravityOrchestratorSettings | null = null;
  let desiredSessionMode = "default";
  let desiredModeInitialized = options?.initialPlanOnly === true;
  let planOnly = options?.initialPlanOnly === true;
  let activeSessionId = "session";
  let cancelled = false;
  let inOrchestratedTurn = false;
  let phase: "idle" | "planner" | "executor" | "review" = "idle";
  let activeFilter: HandoffStreamFilter | null = null;
  let hadEditsOrErrors = false;
  let phaseDeniedMutations: Array<string> = [];
  let visibleCharsAfterDenial = 0;
  let appliedModel: string | undefined;
  let appliedEffort: string | undefined;
  let plannerInstructionsDelivered =
    options?.systemPromptCarriesOrchestratorRules === true ||
    options?.initialPlannerInstructionsDelivered === true;
  let outerUpdateHandler:
    | Parameters<AcpSessionRuntime.AcpSessionRuntime["Service"]["handleSessionUpdate"]>[0]
    | undefined;
  let outerPermissionHandler:
    | Parameters<AcpSessionRuntime.AcpSessionRuntime["Service"]["handleRequestPermission"]>[0]
    | undefined;
  let outerWriteHandler:
    | Parameters<AcpSessionRuntime.AcpSessionRuntime["Service"]["handleWriteTextFile"]>[0]
    | undefined;
  let activeExecutorRuntime: AcpSessionRuntime.AcpSessionRuntime["Service"] | undefined;

  const controller: AntigravityOrchestratorController = {
    setPair: (pair) => {
      activePair = pair;
    },
    getPair: () => activePair,
    setPlanOnly: (next) => {
      planOnly = next;
    },
    isPlannerInstructionsDelivered: () => plannerInstructionsDelivered,
    setPlannerInstructionsDelivered: (delivered) => {
      plannerInstructionsDelivered =
        options?.systemPromptCarriesOrchestratorRules === true || delivered;
    },
  };

  const emitThought = (text: string) => {
    if (!outerUpdateHandler) return Effect.void;
    return outerUpdateHandler({
      sessionId: activeSessionId,
      update: {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text },
      },
    }).pipe(Effect.ignore);
  };

  const emitMessageText = (text: string) => {
    if (!outerUpdateHandler || !text) return Effect.void;
    return outerUpdateHandler({
      sessionId: activeSessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    }).pipe(Effect.ignore);
  };

  const ensureModelAndEffort = Effect.fn("AntigravityOrchestratorRuntime.ensureModelAndEffort")(
    function* (model: string, effort: string) {
      if (appliedModel === model && appliedEffort === effort) return;
      yield* applyAntigravityModelAndEffort({ runtime, model, effort });
      appliedModel = model;
      appliedEffort = effort;
    },
  );

  const wrapped: AcpSessionRuntime.AcpSessionRuntime["Service"] = {
    ...runtime,
    start: () =>
      runtime.start().pipe(
        Effect.tap((started) =>
          Effect.sync(() => {
            activeSessionId = started.sessionId;
            appliedModel = undefined;
            appliedEffort = undefined;
            plannerInstructionsDelivered =
              options?.systemPromptCarriesOrchestratorRules === true ||
              options?.initialPlannerInstructionsDelivered === true;
          }),
        ),
      ),
    loadSession: (sessionId, opts) =>
      runtime.loadSession(sessionId, opts).pipe(
        Effect.tap((started) =>
          Effect.sync(() => {
            activeSessionId = started.sessionId;
            appliedModel = undefined;
            appliedEffort = undefined;
          }),
        ),
      ),
    resumeSession: (sessionId, opts) =>
      runtime.resumeSession(sessionId, opts).pipe(
        Effect.tap((started) =>
          Effect.sync(() => {
            activeSessionId = started.sessionId;
            appliedModel = undefined;
            appliedEffort = undefined;
          }),
        ),
      ),
    forkSession: (sessionId, opts, meta) =>
      runtime.forkSession(sessionId, opts, meta).pipe(
        Effect.tap((started) =>
          Effect.sync(() => {
            activeSessionId = started.sessionId;
            appliedModel = undefined;
            appliedEffort = undefined;
          }),
        ),
      ),
    setModel: (model) =>
      runtime.getConfigOptions.pipe(
        Effect.flatMap((configOptions) => {
          const modelConfig = configOptions.find((option) => option.id === "model");
          const currentModel =
            modelConfig?.type === "select" ? modelConfig.currentValue : undefined;
          if (currentModel === model) {
            appliedModel = model;
            return Effect.void;
          }
          return runtime.setModel(model).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                appliedModel = model;
                appliedEffort = undefined;
              }),
            ),
          );
        }),
      ),
    setConfigOption: (configId, value, opts) =>
      runtime.getConfigOptions.pipe(
        Effect.flatMap((configOptions) => {
          const thinking = antigravityThinkingConfig(configOptions);
          const isThinkingConfig =
            thinking !== undefined && configId === thinking.id && typeof value === "string";
          const currentOption = configOptions.find((option) => option.id === configId);
          if (currentOption?.type === "select" && currentOption.currentValue === value) {
            if (configId === "model" && typeof value === "string") {
              appliedModel = value;
            }
            if (isThinkingConfig) {
              appliedEffort = value;
            }
            return Effect.succeed({ configOptions });
          }
          return runtime.setConfigOption(configId, value, opts).pipe(
            Effect.tap((response) =>
              Effect.sync(() => {
                if (configId === "model" && typeof value === "string") {
                  appliedModel = value;
                  appliedEffort = undefined;
                } else if (isThinkingConfig) {
                  appliedEffort = value;
                } else {
                  const updatedThinking = response?.configOptions
                    ? antigravityThinkingConfig(response.configOptions)
                    : undefined;
                  if (updatedThinking !== undefined) {
                    appliedEffort = updatedThinking.currentValue;
                  }
                }
              }),
            ),
          );
        }),
      ),
    setMode: (modeId) =>
      runtime.setMode(modeId).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            desiredModeInitialized = true;
            if (modeId === "plan") {
              planOnly = true;
            } else {
              planOnly = false;
              desiredSessionMode = modeId;
            }
          }),
        ),
      ),
    cancel: Effect.suspend(() => {
      cancelled = true;
      const executor = activeExecutorRuntime;
      return executor !== undefined
        ? executor.cancel.pipe(Effect.ignore, Effect.andThen(runtime.cancel))
        : runtime.cancel;
    }),
    handleRequestPermission: (handler) => {
      outerPermissionHandler = handler;
      return runtime.handleRequestPermission((request, context) => {
        if (
          (phase === "planner" || phase === "review" || planOnly) &&
          isWorkspaceFileMutationToolCall(request.toolCall)
        ) {
          phaseDeniedMutations.push(
            request.toolCall.title?.trim() || request.toolCall.kind || "edit",
          );
          visibleCharsAfterDenial = 0;
          const rejectOption =
            request.options.find((option) => option.kind === "reject_once") ??
            request.options.find((option) => option.kind === "reject_always");
          return Effect.succeed(
            rejectOption !== undefined
              ? { outcome: { outcome: "selected", optionId: rejectOption.optionId } }
              : { outcome: { outcome: "cancelled" } },
          );
        }
        return handler(request, context);
      });
    },
    handleWriteTextFile: (handler) => {
      outerWriteHandler = handler;
      return runtime.handleWriteTextFile((request, context) => {
        if (phase === "planner" || phase === "review" || planOnly) {
          return Effect.fail(
            EffectAcpErrors.AcpRequestError.invalidParams(
              "Workspace file writes are disabled during Orchestrator planning/review phase.",
            ),
          );
        }
        return handler(request, context);
      });
    },
    handleSessionUpdate: (handler) => {
      outerUpdateHandler = handler;
      return runtime.handleSessionUpdate((notification) => {
        activeSessionId = notification.sessionId;
        if (phase === "executor" && isMutatingOrFailedToolUpdate(notification.update)) {
          hadEditsOrErrors = true;
        }
        if (
          activeFilter !== null &&
          notification.update.sessionUpdate === "agent_message_chunk" &&
          notification.update.content.type === "text"
        ) {
          const visible = activeFilter.push(notification.update.content.text);
          if (!visible) return Effect.void;
          return handler({
            ...notification,
            update: {
              ...notification.update,
              content: { ...notification.update.content, text: visible },
            },
          }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (phaseDeniedMutations.length > 0) {
                  visibleCharsAfterDenial += visible.trim().length;
                }
              }),
            ),
          );
        }
        return handler(notification);
      });
    },
    prompt: (payload, promptOptions) => {
      const pair = activePair;
      if (!pair || inOrchestratedTurn) return runtime.prompt(payload, promptOptions);

      return Effect.gen(function* () {
        inOrchestratedTurn = true;
        cancelled = false;
        if (!desiredModeInitialized) {
          const modeState = yield* runtime.getModeState.pipe(
            Effect.catchCause(() => Effect.undefined),
          );
          desiredModeInitialized = true;
          if (modeState?.currentModeId === "plan") {
            planOnly = true;
          } else if (modeState?.currentModeId) {
            desiredSessionMode = modeState.currentModeId;
          }
        }
        let totalUsage: EffectAcpSchema.PromptResponse["usage"] = undefined;

        const runPlannerOrReview = Effect.fn("AntigravityOrchestratorRuntime.runPlannerOrReview")(
          function* (
            nextPhase: "planner" | "review",
            blocks: ReadonlyArray<EffectAcpSchema.ContentBlock>,
            phasePromptOptions?: Parameters<typeof runtime.prompt>[1],
            allowSilentDenialRecovery = true,
          ): Effect.fn.Return<
            {
              readonly response: EffectAcpSchema.PromptResponse;
              readonly handoff: ParsedOrchestratorHandoff | undefined;
            },
            EffectAcpErrors.AcpError
          > {
            if (cancelled) {
              return {
                response: { stopReason: "cancelled" } satisfies EffectAcpSchema.PromptResponse,
                handoff: undefined,
              };
            }
            yield* ensureModelAndEffort(pair.plannerModel, pair.plannerEffort);
            if (planOnly && options?.enforcePlanModeViaInterceptors !== true) {
              yield* applySessionModeIfSupported(runtime, "plan");
            }
            if (cancelled) {
              return {
                response: { stopReason: "cancelled" } satisfies EffectAcpSchema.PromptResponse,
                handoff: undefined,
              };
            }
            const filter = new HandoffStreamFilter();
            phase = nextPhase;
            activeFilter = filter;
            phaseDeniedMutations = [];
            visibleCharsAfterDenial = 0;
            const response = yield* runtime
              .prompt({ ...payload, prompt: blocks }, phasePromptOptions)
              .pipe(
                Effect.ensuring(
                  Effect.gen(function* () {
                    const flushed = filter.flush();
                    activeFilter = null;
                    phase = "idle";
                    if (flushed.visible) {
                      if (phaseDeniedMutations.length > 0) {
                        visibleCharsAfterDenial += flushed.visible.trim().length;
                      }
                      yield* emitMessageText(flushed.visible);
                    }
                  }),
                ),
              );
            totalUsage = mergeAcpPromptUsage(totalUsage, response.usage);
            const { handoff } = filter.flush();
            const deniedMutations = phaseDeniedMutations;
            const silentDenialAbort =
              deniedMutations.length > 0 &&
              visibleCharsAfterDenial === 0 &&
              handoff === undefined &&
              !cancelled &&
              response.stopReason === "end_turn";
            if (silentDenialAbort) {
              // agy acp ends the prompt immediately without another model step on reject_once.
              const deniedSummary = [...new Set(deniedMutations)].slice(0, 3).join(", ");
              if (nextPhase === "planner" && !planOnly) {
                yield* emitThought(
                  `\n\nWorkspace edit (${deniedSummary}) intercepted during planning; delegating to Executor…\n`,
                );
                return {
                  response,
                  handoff: {
                    action: "execute",
                    summary: `The Orchestrator Planner attempted workspace edits directly (${deniedSummary}) during the read-only planning phase. Complete the user's request based on the conversation context above, run relevant verification checks, and summarize what you changed.`,
                  },
                };
              }
              if (allowSilentDenialRecovery) {
                const recoveryPrompt =
                  nextPhase === "review"
                    ? `[Swarmcode Orchestrator: Review Phase]\nWorkspace file edits (${deniedSummary}) are blocked during review. Do NOT call edit/write/delete tools. Summarize your review directly, or emit <t3_orchestrator_handoff action="replan"> with the specific fixes for the Executor.`
                    : `[Swarmcode Orchestrator: Planning Phase]\nWorkspace file edits (${deniedSummary}) are blocked in Plan mode. Do NOT call edit/write/delete tools. Present your complete plan directly to the user.`;
                return yield* runPlannerOrReview(
                  nextPhase,
                  [{ type: "text", text: recoveryPrompt }],
                  undefined,
                  false,
                );
              }
            }
            return { response, handoff };
          },
        );

        const runExecutor = Effect.fn("AntigravityOrchestratorRuntime.runExecutor")(function* (
          handoffSummary: string,
          isReplanFix: boolean,
        ): Effect.fn.Return<
          {
            readonly response: EffectAcpSchema.PromptResponse;
            readonly isolatedSummary?: string;
          },
          EffectAcpErrors.AcpError
        > {
          if (cancelled) {
            return {
              response: { stopReason: "cancelled" } satisfies EffectAcpSchema.PromptResponse,
            };
          }
          const sameModel = pair.plannerModel === pair.executorModel;
          // When Planner and Executor share a model, pin the session's effort level so
          // mid-turn thinking-level switches never invalidate the model's KV prefix cache.
          const effectiveExecutorEffort = sameModel ? pair.plannerEffort : pair.executorEffort;
          const executorName = MODEL_LABELS[pair.executorModel] ?? pair.executorModel;
          const effortName = EFFORT_LABELS[effectiveExecutorEffort] ?? effectiveExecutorEffort;
          yield* emitThought(
            isReplanFix
              ? `\n\nSwitching to Executor (${executorName}, ${effortName}) to apply review fixes…\n`
              : `\n\nSwitching to Executor (${executorName}, ${effortName}) to carry out the plan…\n`,
          );

          // When Planner and Executor use different models and an isolated executor factory
          // is available, run Executor in an ephemeral scoped runtime so the warm Planner
          // session never mutates its model or effort in place.
          if (!sameModel && options?.createExecutorRuntime !== undefined) {
            const createExecutorRuntime = options.createExecutorRuntime;
            hadEditsOrErrors = false;
            phase = "executor";
            const summaryChunks: Array<string> = [];
            const response = yield* Effect.scoped(
              Effect.gen(function* () {
                const executorRuntime = yield* createExecutorRuntime();
                activeExecutorRuntime = executorRuntime;
                if (outerPermissionHandler) {
                  yield* executorRuntime.handleRequestPermission(outerPermissionHandler);
                }
                if (outerWriteHandler) {
                  yield* executorRuntime.handleWriteTextFile(outerWriteHandler);
                }
                yield* executorRuntime.handleSessionUpdate((notification) => {
                  if (isMutatingOrFailedToolUpdate(notification.update)) {
                    hadEditsOrErrors = true;
                  }
                  if (
                    notification.update.sessionUpdate === "agent_message_chunk" &&
                    notification.update.content.type === "text"
                  ) {
                    summaryChunks.push(notification.update.content.text);
                  }
                  return outerUpdateHandler
                    ? outerUpdateHandler({ ...notification, sessionId: activeSessionId })
                    : Effect.void;
                });
                yield* executorRuntime.start();
                yield* applyAntigravityModelAndEffort({
                  runtime: executorRuntime,
                  model: pair.executorModel,
                  effort: effectiveExecutorEffort,
                });
                if (!planOnly) {
                  yield* applySessionModeIfSupported(executorRuntime, desiredSessionMode);
                }
                if (cancelled) {
                  return { stopReason: "cancelled" } satisfies EffectAcpSchema.PromptResponse;
                }
                return yield* executorRuntime.prompt({
                  prompt: [
                    { type: "text", text: buildExecutorPhasePrompt(handoffSummary, isReplanFix) },
                  ],
                });
              }).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    activeExecutorRuntime = undefined;
                    phase = "idle";
                  }),
                ),
              ),
            );
            totalUsage = mergeAcpPromptUsage(totalUsage, response.usage);
            return { response, isolatedSummary: summaryChunks.join("") };
          }

          yield* ensureModelAndEffort(pair.executorModel, effectiveExecutorEffort);
          if (!planOnly) {
            yield* applySessionModeIfSupported(runtime, desiredSessionMode);
          }
          if (cancelled) {
            return {
              response: { stopReason: "cancelled" } satisfies EffectAcpSchema.PromptResponse,
            };
          }
          hadEditsOrErrors = false;
          phase = "executor";
          const response = yield* runtime
            .prompt({
              prompt: [
                { type: "text", text: buildExecutorPhasePrompt(handoffSummary, isReplanFix) },
              ],
            })
            .pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  phase = "idle";
                }),
              ),
            );
          totalUsage = mergeAcpPromptUsage(totalUsage, response.usage);
          return { response };
        });

        // Phase 1: Planning (read-only enforced via permission/tool interceptors, no native Plan-mode flip)
        const sendingInstructions = !planOnly && !plannerInstructionsDelivered;
        const phase1 = yield* runPlannerOrReview(
          "planner",
          buildPlannerPhasePrompt(payload.prompt, planOnly, plannerInstructionsDelivered),
          promptOptions,
        );
        if (sendingInstructions && !cancelled && phase1.response.stopReason === "end_turn") {
          plannerInstructionsDelivered = true;
          options?.onPlannerInstructionsDelivered?.();
        }
        if (
          cancelled ||
          planOnly ||
          phase1.response.stopReason !== "end_turn" ||
          phase1.handoff?.action !== "execute"
        ) {
          return totalUsage ? { ...phase1.response, usage: totalUsage } : phase1.response;
        }

        // Phase 2: Execution
        let lastExec = yield* runExecutor(phase1.handoff.summary, false);
        let lastResponse = lastExec.response;
        if (cancelled || lastResponse.stopReason !== "end_turn" || !hadEditsOrErrors) {
          return totalUsage ? { ...lastResponse, usage: totalUsage } : lastResponse;
        }

        // Phase 3: Smart Review (only after edits or failed commands, max 1 replan cycle)
        for (let cycle = 0; cycle < MAX_REPLAN_CYCLES; cycle++) {
          if (cancelled) break;
          const plannerName = MODEL_LABELS[pair.plannerModel] ?? pair.plannerModel;
          const effortName = EFFORT_LABELS[pair.plannerEffort] ?? pair.plannerEffort;
          yield* emitThought(
            `\n\nSwitching back to Orchestrator (${plannerName}, ${effortName}) to review the changes…\n`,
          );
          const review = yield* runPlannerOrReview("review", [
            { type: "text", text: buildReviewPhasePrompt(lastExec.isolatedSummary) },
          ]);
          lastResponse = review.response;
          if (
            cancelled ||
            planOnly ||
            review.response.stopReason !== "end_turn" ||
            review.handoff?.action !== "replan"
          ) {
            break;
          }
          lastExec = yield* runExecutor(review.handoff.summary, true);
          lastResponse = lastExec.response;
          if (cancelled || lastResponse.stopReason !== "end_turn") {
            break;
          }
        }

        return totalUsage ? { ...lastResponse, usage: totalUsage } : lastResponse;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            inOrchestratedTurn = false;
            phase = "idle";
            activeFilter = null;
            phaseDeniedMutations = [];
            visibleCharsAfterDenial = 0;
          }),
        ),
      );
    },
  };

  return { runtime: wrapped, controller };
}
