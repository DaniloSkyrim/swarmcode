import {
  ANTIGRAVITY_ORCHESTRATOR_MODEL,
  ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  applyAntigravityModelAndEffort,
  HandoffStreamFilter,
  resolveAntigravityOrchestratorRuntimePair,
  wrapAntigravityOrchestratorRuntime,
} from "./AntigravityOrchestratorRuntime.ts";

interface MockStepResult {
  readonly chunks?: ReadonlyArray<string>;
  readonly toolUpdates?: ReadonlyArray<EffectAcpSchema.SessionNotification["update"]>;
  readonly stopReason?: EffectAcpSchema.PromptResponse["stopReason"];
  readonly usage?: EffectAcpSchema.PromptResponse["usage"];
  readonly failError?: unknown;
}

function makeMockAcpRuntime(steps: ReadonlyArray<MockStepResult>) {
  const calls: Array<{
    readonly type: "setModel" | "setConfigOption" | "setMode" | "prompt" | "cancel";
    readonly detail: unknown;
  }> = [];
  const emitted: Array<EffectAcpSchema.SessionNotification> = [];
  let currentModel = "gemini-4-neon";
  let currentEffort = "medium";
  let currentMode = "default";
  let stepIndex = 0;
  let permissionHandler:
    | ((
        request: EffectAcpSchema.RequestPermissionRequest,
        context: { readonly requestId: unknown },
      ) => Effect.Effect<EffectAcpSchema.RequestPermissionResponse, EffectAcpErrors.AcpError>)
    | undefined;
  let updateHandler:
    | ((notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>)
    | undefined;

  const configOptions = (): ReadonlyArray<EffectAcpSchema.SessionConfigOption> => [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModel,
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      ],
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: currentEffort,
      options:
        currentModel === "gemini-4-carbon"
          ? [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ]
          : [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
              { value: "xhigh", name: "Extra" },
            ],
    },
  ];

  const runtime = {
    start: () => Effect.succeed({ sessionId: "session-1" }),
    resumeSession: (sessionId: string) => Effect.succeed({ sessionId }),
    loadSession: (sessionId: string) => Effect.succeed({ sessionId }),
    forkSession: (sessionId: string) => Effect.succeed({ sessionId: `${sessionId}-fork` }),
    getConfigOptions: Effect.sync(() => configOptions()),
    getModeState: Effect.sync(() => ({
      currentModeId: currentMode,
      availableModes: [
        { id: "default", name: "Default" },
        { id: "plan", name: "Plan" },
        { id: "auto", name: "Auto" },
      ],
    })),
    setModel: (modelId: string) =>
      Effect.sync(() => {
        currentModel = modelId;
        calls.push({ type: "setModel", detail: modelId });
      }),
    setConfigOption: (configId: string, value: string | boolean) =>
      Effect.sync(() => {
        if (configId === "thought_level" && typeof value === "string") {
          currentEffort = value;
        }
        calls.push({ type: "setConfigOption", detail: { configId, value } });
        return { configOptions: configOptions() };
      }),
    setMode: (modeId: string) =>
      Effect.sync(() => {
        currentMode = modeId;
        calls.push({ type: "setMode", detail: modeId });
        return {};
      }),
    cancel: Effect.sync(() => {
      calls.push({ type: "cancel", detail: true });
    }),
    handleRequestPermission: (
      handler: (
        request: EffectAcpSchema.RequestPermissionRequest,
        context: { readonly requestId: unknown },
      ) => Effect.Effect<EffectAcpSchema.RequestPermissionResponse, EffectAcpErrors.AcpError>,
    ) => {
      permissionHandler = handler;
      return Effect.void;
    },
    handleWriteTextFile: () => Effect.void,
    handleCreateTerminal: () => Effect.void,
    handleSessionUpdate: (
      handler: (notification: EffectAcpSchema.SessionNotification) => Effect.Effect<void>,
    ) => {
      updateHandler = handler;
      return Effect.void;
    },
    prompt: (payload: Omit<EffectAcpSchema.PromptRequest, "sessionId">) =>
      Effect.gen(function* () {
        calls.push({
          type: "prompt",
          detail: {
            model: currentModel,
            effort: currentEffort,
            mode: currentMode,
            blocks: payload.prompt,
          },
        });
        const step = steps[stepIndex++] ?? {};
        if (step.failError !== undefined) {
          return yield* Effect.fail(step.failError as never);
        }
        for (const toolUpdate of step.toolUpdates ?? []) {
          if (updateHandler) {
            yield* updateHandler({ sessionId: "session-1", update: toolUpdate });
          }
        }
        for (const chunk of step.chunks ?? []) {
          if (updateHandler) {
            yield* updateHandler({
              sessionId: "session-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: chunk },
              },
            });
          }
        }
        return {
          stopReason: step.stopReason ?? "end_turn",
          ...(step.usage ? { usage: step.usage } : {}),
        } satisfies EffectAcpSchema.PromptResponse;
      }),
  } as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];

  return {
    runtime,
    calls,
    emitted,
    setInitialMode: (mode: string) => {
      currentMode = mode;
    },
    requestPermission: (request: EffectAcpSchema.RequestPermissionRequest) =>
      permissionHandler
        ? permissionHandler(request, { requestId: "req-1" })
        : Effect.succeed({ outcome: { outcome: "cancelled" } as const }),
  };
}

describe("HandoffStreamFilter", () => {
  it("strips handoff blocks cleanly across single-character chunk boundaries", () => {
    const filter = new HandoffStreamFilter();
    const full =
      'Here is the plan.\n<t3_orchestrator_handoff action="execute">\nEdit foo.ts\n</t3_orchestrator_handoff>\nDone.';
    let visible = "";
    for (const ch of full) {
      visible += filter.push(ch);
    }
    const flushed = filter.flush();
    visible += flushed.visible;

    expect(visible).toBe("Here is the plan.\n\nDone.");
    expect(flushed.handoff).toEqual({ action: "execute", summary: "Edit foo.ts" });
  });

  it("passes normal text through untouched when no handoff tag exists", () => {
    const filter = new HandoffStreamFilter();
    const text = "Regular answer with <tag>html</tag> and no handoff.";
    const visible = filter.push(text) + filter.flush().visible;
    expect(visible).toBe(text);
    expect(filter.flush().handoff).toBeUndefined();
  });
});

describe("AntigravityOrchestratorRuntime", () => {
  it.effect("finishes simple questions in Phase 1 without invoking Executor", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([
        {
          chunks: ["Direct answer to your question."],
          usage: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
        },
      ]);
      const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
      controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "high",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "low",
      });

      const visibleMessages: string[] = [];
      yield* runtime.handleSessionUpdate((notification) =>
        Effect.sync(() => {
          if (
            notification.update.sessionUpdate === "agent_message_chunk" &&
            notification.update.content.type === "text"
          ) {
            visibleMessages.push(notification.update.content.text);
          }
        }),
      );

      const response = yield* runtime.prompt({
        prompt: [{ type: "text", text: "What does this repo do?" }],
      });

      const promptCalls = mock.calls.filter((call) => call.type === "prompt");
      expect(promptCalls).toHaveLength(1);
      expect(promptCalls[0]?.detail).toMatchObject({
        model: "gemini-4-neon",
        effort: "high",
        mode: "default",
      });
      expect(mock.calls.filter((call) => call.type === "setMode")).toHaveLength(0);
      expect(visibleMessages.join("")).toBe("Direct answer to your question.");
      expect(response.usage).toEqual({ inputTokens: 100, outputTokens: 40, totalTokens: 140 });
    }),
  );

  it.effect(
    "runs Phase 1 -> Phase 2 -> Phase 3 review when Executor edits files and sums usage",
    () =>
      Effect.gen(function* () {
        const mock = makeMockAcpRuntime([
          {
            chunks: [
              "Plan: update utils.ts.\n",
              '<t3_orchestrator_handoff action="execute">Update utils.ts and run tests</t3_orchestrator_handoff>',
            ],
            usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
          },
          {
            toolUpdates: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "tc-1",
                title: "Edit utils.ts",
                kind: "edit",
                status: "completed",
              },
            ],
            chunks: ["Updated utils.ts and tests pass."],
            usage: { inputTokens: 200, outputTokens: 80, totalTokens: 280 },
          },
          {
            chunks: ["Verified: changes match the plan."],
            usage: { inputTokens: 90, outputTokens: 30, totalTokens: 120 },
          },
        ]);
        const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
        controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "xhigh",
          executorModel: "gemini-4-hydrogen",
          executorEffort: "low",
        });

        const visibleMessages: string[] = [];
        const thoughts: string[] = [];
        yield* runtime.handleSessionUpdate((notification) =>
          Effect.sync(() => {
            if (
              notification.update.sessionUpdate === "agent_message_chunk" &&
              notification.update.content.type === "text"
            ) {
              visibleMessages.push(notification.update.content.text);
            } else if (
              notification.update.sessionUpdate === "agent_thought_chunk" &&
              notification.update.content.type === "text"
            ) {
              thoughts.push(notification.update.content.text);
            }
          }),
        );

        const response = yield* runtime.prompt({
          prompt: [{ type: "text", text: "Fix bug in utils.ts" }],
        });

        const promptCalls = mock.calls.filter((call) => call.type === "prompt");
        expect(promptCalls).toHaveLength(3);
        expect(promptCalls[0]?.detail).toMatchObject({
          model: "gemini-4-neon",
          effort: "xhigh",
          mode: "default",
        });
        expect(promptCalls[1]?.detail).toMatchObject({
          model: "gemini-4-hydrogen",
          effort: "low",
          mode: "default",
        });
        expect(promptCalls[2]?.detail).toMatchObject({
          model: "gemini-4-neon",
          effort: "xhigh",
          mode: "default",
        });
        expect(mock.calls.filter((call) => call.type === "setMode")).toHaveLength(0);
        expect(visibleMessages.join("")).not.toContain("t3_orchestrator_handoff");
        expect(thoughts.some((t) => t.includes("Gemini 4 Hydrogen"))).toBe(true);
        expect(thoughts.some((t) => t.includes("review the changes"))).toBe(true);
        expect(response.usage).toEqual({ inputTokens: 390, outputTokens: 160, totalTokens: 550 });
      }),
  );

  it.effect(
    "skips Phase 3 review when Executor performs only read-only actions with no errors",
    () =>
      Effect.gen(function* () {
        const mock = makeMockAcpRuntime([
          {
            chunks: [
              'Plan.\n<t3_orchestrator_handoff action="execute">Check file</t3_orchestrator_handoff>',
            ],
          },
          {
            toolUpdates: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "tc-read",
                title: "Read config.ts",
                kind: "read",
                status: "completed",
              },
            ],
            chunks: ["Read config.ts, nothing needed changing."],
          },
        ]);
        const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
        controller.setPair({
          plannerModel: "gemini-4-carbon",
          plannerEffort: "high",
          executorModel: "gemini-4-carbon",
          executorEffort: "medium",
        });

        yield* runtime.handleSessionUpdate(() => Effect.void);
        yield* runtime.prompt({ prompt: [{ type: "text", text: "Check config" }] });

        const promptCalls = mock.calls.filter((call) => call.type === "prompt");
        expect(promptCalls).toHaveLength(2);
      }),
  );

  it.effect("bounds replan cycles to at most 1 follow-up Executor pass", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([
        {
          chunks: ['<t3_orchestrator_handoff action="execute">Implement</t3_orchestrator_handoff>'],
        },
        {
          toolUpdates: [
            {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              title: "Edit a.ts",
              kind: "edit",
              status: "completed",
            },
          ],
          chunks: ["Edited a.ts"],
        },
        {
          chunks: [
            'Needs fix\n<t3_orchestrator_handoff action="replan">Fix typo</t3_orchestrator_handoff>',
          ],
        },
        {
          chunks: ["Fixed typo."],
        },
      ]);
      const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
      controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "medium",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "medium",
      });

      yield* runtime.handleSessionUpdate(() => Effect.void);
      yield* runtime.prompt({ prompt: [{ type: "text", text: "Implement feature" }] });

      const promptCalls = mock.calls.filter((call) => call.type === "prompt");
      expect(promptCalls).toHaveLength(4);
      expect(promptCalls[3]?.detail).toMatchObject({ model: "gemini-4-hydrogen", mode: "default" });
    }),
  );

  it.effect("never triggers Executor when planOnly is enabled", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([
        {
          chunks: [
            'Plan\n<t3_orchestrator_handoff action="execute">Do it</t3_orchestrator_handoff>',
          ],
        },
      ]);
      const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime, {
        initialPlanOnly: true,
      });
      controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "medium",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "medium",
      });

      yield* runtime.handleSessionUpdate(() => Effect.void);
      yield* runtime.prompt({ prompt: [{ type: "text", text: "Plan only" }] });

      const promptCalls = mock.calls.filter((call) => call.type === "prompt");
      expect(promptCalls).toHaveLength(1);
      const modeState = yield* mock.runtime.getModeState;
      expect(modeState?.currentModeId).toBe("plan");
    }),
  );

  it.effect("keeps plan mode after setMode('plan') and restores mode when Phase 3 fails", () =>
    Effect.gen(function* () {
      const planMock = makeMockAcpRuntime([
        {
          chunks: [
            'Plan\n<t3_orchestrator_handoff action="execute">Do it</t3_orchestrator_handoff>',
          ],
        },
      ]);
      const planWrapped = wrapAntigravityOrchestratorRuntime(planMock.runtime);
      planWrapped.controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "medium",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "medium",
      });
      yield* planWrapped.runtime.handleSessionUpdate(() => Effect.void);
      yield* planWrapped.runtime.setMode("plan");
      yield* planWrapped.runtime.prompt({ prompt: [{ type: "text", text: "Stay in plan" }] });
      expect((yield* planMock.runtime.getModeState)?.currentModeId).toBe("plan");

      const phase3Mock = makeMockAcpRuntime([
        {
          chunks: [
            'Plan\n<t3_orchestrator_handoff action="execute">Edit</t3_orchestrator_handoff>',
          ],
        },
        {
          toolUpdates: [
            {
              sessionUpdate: "tool_call",
              toolCallId: "tc-edit",
              title: "Edit file",
              kind: "edit",
              status: "completed",
            },
          ],
          chunks: ["Edited."],
        },
        { failError: new Error("review failed") },
      ]);
      const phase3Wrapped = wrapAntigravityOrchestratorRuntime(phase3Mock.runtime);
      phase3Wrapped.controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "high",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "low",
      });
      yield* phase3Wrapped.runtime.handleSessionUpdate(() => Effect.void);
      yield* phase3Wrapped.runtime.setMode("auto");
      const result = yield* Effect.exit(
        phase3Wrapped.runtime.prompt({ prompt: [{ type: "text", text: "Run full flow" }] }),
      );
      expect(result._tag).toBe("Failure");
      expect((yield* phase3Mock.runtime.getModeState)?.currentModeId).toBe("auto");
    }),
  );

  it.effect("preserves original prompt failure when cleanup mode lookup defects", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([{ failError: new Error("planner boom") }]);
      let getModeCalls = 0;
      const flakyRuntime: AcpSessionRuntime.AcpSessionRuntime["Service"] = {
        ...mock.runtime,
        getModeState: Effect.suspend(() => {
          getModeCalls += 1;
          if (getModeCalls > 1) {
            return Effect.die(new Error("runtime closed during cleanup"));
          }
          return mock.runtime.getModeState;
        }),
      };
      const { runtime, controller } = wrapAntigravityOrchestratorRuntime(flakyRuntime);
      controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "high",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "low",
      });
      yield* runtime.handleSessionUpdate(() => Effect.void);
      const result = yield* Effect.exit(
        runtime.prompt({ prompt: [{ type: "text", text: "Fail cleanly" }] }),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(String(result.cause)).toContain("planner boom");
        expect(String(result.cause)).not.toContain("runtime closed during cleanup");
      }
    }),
  );

  it.effect("restores desiredSessionMode when Phase 1 planner fails", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([{ failError: new Error("upstream planner error") }]);
      const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
      controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "high",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "low",
      });

      yield* runtime.handleSessionUpdate(() => Effect.void);
      const result = yield* Effect.exit(
        runtime.prompt({ prompt: [{ type: "text", text: "Trigger failure" }] }),
      );
      expect(result._tag).toBe("Failure");

      const modeState = yield* mock.runtime.getModeState;
      expect(modeState?.currentModeId).toBe("default");
    }),
  );

  it.effect(
    "skips Phase 3 replan Executor when planOnly is enabled mid-flight and ignores failed setMode",
    () =>
      Effect.gen(function* () {
        const mock = makeMockAcpRuntime([
          {
            chunks: [
              '<t3_orchestrator_handoff action="execute">Edit file</t3_orchestrator_handoff>',
            ],
          },
          {
            toolUpdates: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "tc-edit-mid",
                title: "Edit file",
                kind: "edit",
                status: "completed",
              },
            ],
            chunks: ["Edited."],
          },
          {
            chunks: [
              'Needs follow-up\n<t3_orchestrator_handoff action="replan">Fix follow-up</t3_orchestrator_handoff>',
            ],
          },
          {
            chunks: ["Should never run"],
          },
        ]);
        const rejectingRuntime: AcpSessionRuntime.AcpSessionRuntime["Service"] = {
          ...mock.runtime,
          setMode: (modeId) =>
            modeId === "unsupported-mode"
              ? Effect.fail(EffectAcpErrors.AcpRequestError.invalidParams("Unsupported mode"))
              : mock.runtime.setMode(modeId),
        };
        const { runtime, controller } = wrapAntigravityOrchestratorRuntime(rejectingRuntime);
        controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "high",
          executorModel: "gemini-4-hydrogen",
          executorEffort: "low",
        });

        // A rejected setMode must not overwrite desiredSessionMode or planOnly.
        yield* runtime.setMode("auto");
        const badModeExit = yield* Effect.exit(runtime.setMode("unsupported-mode"));
        expect(badModeExit._tag).toBe("Failure");

        // Toggle planOnly mid-flight once review begins so Phase 3 replan never launches Executor.
        yield* runtime.handleSessionUpdate((notification) =>
          Effect.sync(() => {
            if (
              notification.update.sessionUpdate === "agent_thought_chunk" &&
              notification.update.content.type === "text" &&
              notification.update.content.text.includes("review the changes")
            ) {
              controller.setPlanOnly(true);
            }
          }),
        );

        yield* runtime.prompt({ prompt: [{ type: "text", text: "Run with mid-flight planOnly" }] });

        const promptCalls = mock.calls.filter((call) => call.type === "prompt");
        expect(promptCalls).toHaveLength(3);
        expect(promptCalls[1]?.detail).toMatchObject({ mode: "auto" });
        expect((yield* mock.runtime.getModeState)?.currentModeId).toBe("plan");
      }),
  );

  it.effect("resolves runtime pair and clamps Carbon xhigh to high", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([]);
      const configOptions = yield* mock.runtime.getConfigOptions;
      const pair = yield* resolveAntigravityOrchestratorRuntimePair({
        configOptions,
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: ANTIGRAVITY_ORCHESTRATOR_MODEL,
          options: [
            { id: ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerModel, value: "gemini-4-carbon" },
            { id: ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.plannerEffort, value: "xhigh" },
            { id: ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorModel, value: "gemini-4-neon" },
            { id: ANTIGRAVITY_ORCHESTRATOR_OPTION_IDS.executorEffort, value: "xhigh" },
          ],
        },
      });
      expect(pair).toEqual({
        plannerModel: "gemini-4-carbon",
        plannerEffort: "high",
        executorModel: "gemini-4-neon",
        executorEffort: "xhigh",
      });
    }),
  );

  it.effect(
    "enforces read-only permissions during planning without flipping native mode and avoids redundant switches across Q&A turns",
    () =>
      Effect.gen(function* () {
        const mock = makeMockAcpRuntime([{ chunks: ["Answer 1"] }, { chunks: ["Answer 2"] }]);
        mock.setInitialMode("auto");
        const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
        controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "high",
          executorModel: "gemini-4-hydrogen",
          executorEffort: "low",
        });
        let delegatedPermissions = 0;
        yield* runtime.handleRequestPermission(() =>
          Effect.sync(() => {
            delegatedPermissions += 1;
            return { outcome: { outcome: "selected" as const, optionId: "allow" } };
          }),
        );
        let editOutcome: EffectAcpSchema.RequestPermissionResponse | undefined;
        let readOutcome: EffectAcpSchema.RequestPermissionResponse | undefined;
        yield* runtime.handleSessionUpdate(() =>
          Effect.gen(function* () {
            if (editOutcome !== undefined) return;
            editOutcome = yield* mock.requestPermission({
              sessionId: "session-1",
              toolCall: { toolCallId: "tc-edit", title: "Edit file", kind: "edit" },
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            });
            readOutcome = yield* mock.requestPermission({
              sessionId: "session-1",
              toolCall: { toolCallId: "tc-read", title: "Read file", kind: "read" },
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            });
          }),
        );

        yield* runtime.prompt({ prompt: [{ type: "text", text: "First question" }] });
        yield* runtime.prompt({ prompt: [{ type: "text", text: "Second question" }] });

        expect(editOutcome).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
        expect(readOutcome).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
        expect(delegatedPermissions).toBe(1);
        expect(mock.calls.filter((call) => call.type === "setMode")).toHaveLength(0);
        // Current model already matched plannerModel ("gemini-4-neon"), so 0 redundant setModel RPCs.
        expect(mock.calls.filter((call) => call.type === "setModel")).toHaveLength(0);
        expect((yield* mock.runtime.getModeState)?.currentModeId).toBe("auto");
        const promptCalls = mock.calls.filter((call) => call.type === "prompt");
        expect(promptCalls).toHaveLength(2);
        // Planning instructions are delivered once per session, not repeated on Turn 2.
        expect(
          (promptCalls[0]?.detail as { blocks?: ReadonlyArray<unknown> } | undefined)?.blocks,
        ).toHaveLength(2);
        expect(
          (promptCalls[1]?.detail as { blocks?: ReadonlyArray<unknown> } | undefined)?.blocks,
        ).toHaveLength(1);
      }),
  );

  it.effect(
    "delegates shell and MCP execute permissions during planning while blocking file mutations and recovering from silent agy aborts",
    () =>
      Effect.gen(function* () {
        let cmdOutcome: EffectAcpSchema.RequestPermissionResponse | undefined;
        let mcpOutcome: EffectAcpSchema.RequestPermissionResponse | undefined;
        let editOutcome: EffectAcpSchema.RequestPermissionResponse | undefined;
        const mock = makeMockAcpRuntime([
          // Turn 1: planner runs shell command + MCP call, both must delegate to handler (no silent abort)
          { chunks: ["Fetched X post and analyzed it."] },
          // Turn 2: planner tries edit_file, gets rejected, and agy aborts silently with zero chunks
          { chunks: [] },
          // Turn 2 Phase 2: automatic Executor handoff completes the edit
          {
            toolUpdates: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "tc-exec-edit",
                title: "Edit file",
                kind: "edit",
                status: "completed",
              },
            ],
            chunks: ["Executor applied the edit."],
          },
          // Turn 2 Phase 3: review tries an edit and agy aborts silently -> 1 bounded recovery prompt
          { chunks: [] },
          { chunks: ["Review summary after recovery."] },
        ]);
        let promptSeq = 0;
        const runtimeWithPermissionTrigger: AcpSessionRuntime.AcpSessionRuntime["Service"] = {
          ...mock.runtime,
          prompt: (payload) =>
            Effect.gen(function* () {
              promptSeq += 1;
              if (promptSeq === 1) {
                cmdOutcome = yield* mock.requestPermission({
                  sessionId: "session-1",
                  toolCall: { toolCallId: "tc-cmd", title: "Ran command", kind: "execute" },
                  options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                  ],
                });
                mcpOutcome = yield* mock.requestPermission({
                  sessionId: "session-1",
                  toolCall: {
                    toolCallId: "tc-mcp",
                    title: "Run mcp_agy-fast_fast_batch_search",
                    kind: "other",
                  },
                  options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                  ],
                });
              } else if (promptSeq === 2 || promptSeq === 4) {
                editOutcome = yield* mock.requestPermission({
                  sessionId: "session-1",
                  toolCall: {
                    toolCallId: `tc-edit-${promptSeq}`,
                    title: "Edit app.ts",
                    kind: "edit",
                  },
                  options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                  ],
                });
              }
              return yield* mock.runtime.prompt(payload);
            }),
        };

        const { runtime, controller } = wrapAntigravityOrchestratorRuntime(
          runtimeWithPermissionTrigger,
        );
        controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "high",
          executorModel: "gemini-4-neon",
          executorEffort: "low",
        });

        let delegatedPermissions = 0;
        yield* runtime.handleRequestPermission(() =>
          Effect.sync(() => {
            delegatedPermissions += 1;
            return { outcome: { outcome: "selected" as const, optionId: "allow" } };
          }),
        );
        const visible: string[] = [];
        yield* runtime.handleSessionUpdate((notification) =>
          Effect.sync(() => {
            if (
              notification.update.sessionUpdate === "agent_message_chunk" &&
              notification.update.content.type === "text"
            ) {
              visible.push(notification.update.content.text);
            }
          }),
        );

        // Turn 1: Q&A with shell command + MCP lookup completes directly without invoking Executor
        yield* runtime.prompt({ prompt: [{ type: "text", text: "Read this X post" }] });
        expect(cmdOutcome).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
        expect(mcpOutcome).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
        expect(delegatedPermissions).toBe(2);
        expect(mock.calls.filter((call) => call.type === "prompt")).toHaveLength(1);

        // Turn 2: planner silent abort after blocked edit hands off to Executor, and review recovers
        yield* runtime.prompt({ prompt: [{ type: "text", text: "Fix app.ts" }] });
        expect(editOutcome).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
        const promptCalls = mock.calls.filter((call) => call.type === "prompt");
        expect(promptCalls).toHaveLength(5);
        // Same-model planner/executor pins effort to plannerEffort ("high") to avoid KV cache reset.
        expect(promptCalls[2]?.detail).toMatchObject({ model: "gemini-4-neon", effort: "high" });
        expect(visible.join("")).toContain("Fetched X post and analyzed it.");
        expect(visible.join("")).toContain("Executor applied the edit.");
        expect(visible.join("")).toContain("Review summary after recovery.");
      }),
  );

  it.effect("aborts before launching runtime.prompt when cancelled during model setup", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([{ chunks: ["Should never run"] }]);
      let cancelTrigger: Effect.Effect<void, EffectAcpErrors.AcpError> | undefined;
      const slowSetModelRuntime: AcpSessionRuntime.AcpSessionRuntime["Service"] = {
        ...mock.runtime,
        setModel: (modelId) =>
          mock.runtime.setModel(modelId).pipe(Effect.andThen(cancelTrigger ?? Effect.void)),
      };
      const { runtime, controller } = wrapAntigravityOrchestratorRuntime(slowSetModelRuntime);
      cancelTrigger = runtime.cancel;
      controller.setPair({
        plannerModel: "gemini-4-carbon",
        plannerEffort: "high",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "low",
      });
      yield* runtime.handleSessionUpdate(() => Effect.void);

      const response = yield* runtime.prompt({ prompt: [{ type: "text", text: "Stop me" }] });
      expect(response.stopReason).toBe("cancelled");
      expect(mock.calls.filter((call) => call.type === "prompt")).toHaveLength(0);
    }),
  );

  it.effect("forwards concurrent steers directly without clobbering active orchestrated turn", () =>
    Effect.gen(function* () {
      const mock = makeMockAcpRuntime([
        {
          chunks: ['<t3_orchestrator_handoff action="execute">Run edit</t3_orchestrator_handoff>'],
        },
        { chunks: ["Steered response"] },
        {
          toolUpdates: [
            {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              title: "Edit file",
              kind: "edit",
              status: "completed",
            },
          ],
          chunks: ["Executor finished"],
        },
        { chunks: ["Review ok"] },
      ]);
      const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
      controller.setPair({
        plannerModel: "gemini-4-neon",
        plannerEffort: "high",
        executorModel: "gemini-4-hydrogen",
        executorEffort: "low",
      });
      let steered = false;
      yield* runtime.handleSessionUpdate(() =>
        Effect.suspend(() => {
          if (steered) return Effect.void;
          steered = true;
          return runtime
            .prompt({ prompt: [{ type: "text", text: "Mid-turn steer" }] })
            .pipe(Effect.asVoid);
        }),
      );

      yield* runtime.prompt({ prompt: [{ type: "text", text: "Main request" }] });
      const promptCalls = mock.calls.filter((call) => call.type === "prompt");
      // 1: planner, 2: forwarded steer (no boilerplate), 3: executor, 4: review
      expect(promptCalls).toHaveLength(4);
      const steerBlocks = (
        promptCalls[1]?.detail as
          | { blocks?: ReadonlyArray<{ type: string; text: string }> }
          | undefined
      )?.blocks;
      expect(steerBlocks).toEqual([{ type: "text", text: "Mid-turn steer" }]);
    }),
  );

  it.effect(
    "avoids duplicate Turn-1 setModel/setConfigOption RPCs after pre-prompt configuration",
    () =>
      Effect.gen(function* () {
        const mock = makeMockAcpRuntime([{ chunks: ["Direct answer"] }]);
        const { runtime, controller } = wrapAntigravityOrchestratorRuntime(mock.runtime);
        controller.setPair({
          plannerModel: "gemini-4-carbon",
          plannerEffort: "high",
          executorModel: "gemini-4-hydrogen",
          executorEffort: "low",
        });

        // Simulates AntigravityAdapterV2 configuring model + effort before Turn 1 prompt.
        yield* applyAntigravityModelAndEffort({
          runtime,
          model: "gemini-4-carbon",
          effort: "high",
        });
        yield* runtime.handleSessionUpdate(() => Effect.void);
        yield* runtime.prompt({ prompt: [{ type: "text", text: "Hello" }] });

        expect(mock.calls.filter((call) => call.type === "setModel")).toHaveLength(1);
        expect(mock.calls.filter((call) => call.type === "setConfigOption")).toHaveLength(1);
      }),
  );

  it.effect(
    "omits ANTIGRAVITY_ORCHESTRATOR_SYSTEM_PROMPT on resume when system prompt or delivered state carries it",
    () =>
      Effect.gen(function* () {
        const mock1 = makeMockAcpRuntime([{ chunks: ["Resumed answer"] }]);
        const wrappedWithSystemPrompt = wrapAntigravityOrchestratorRuntime(mock1.runtime, {
          systemPromptCarriesOrchestratorRules: true,
        });
        wrappedWithSystemPrompt.controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "high",
          executorModel: "gemini-4-neon",
          executorEffort: "low",
        });
        yield* wrappedWithSystemPrompt.runtime.handleSessionUpdate(() => Effect.void);
        yield* wrappedWithSystemPrompt.runtime.start();
        yield* wrappedWithSystemPrompt.runtime.prompt({
          prompt: [{ type: "text", text: "Continue task" }],
        });
        const blocks1 = (
          mock1.calls.find((call) => call.type === "prompt")?.detail as {
            blocks?: ReadonlyArray<unknown>;
          }
        )?.blocks;
        expect(blocks1).toHaveLength(1);

        let persisted = false;
        const mock2 = makeMockAcpRuntime([{ chunks: ["First turn"] }]);
        const firstSession = wrapAntigravityOrchestratorRuntime(mock2.runtime, {
          onPlannerInstructionsDelivered: () => {
            persisted = true;
          },
        });
        firstSession.controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "high",
          executorModel: "gemini-4-neon",
          executorEffort: "low",
        });
        yield* firstSession.runtime.handleSessionUpdate(() => Effect.void);
        yield* firstSession.runtime.prompt({ prompt: [{ type: "text", text: "Turn 1" }] });
        expect(persisted).toBe(true);
        expect(firstSession.controller.isPlannerInstructionsDelivered()).toBe(true);

        const mock3 = makeMockAcpRuntime([{ chunks: ["Resumed after idle"] }]);
        const resumedSession = wrapAntigravityOrchestratorRuntime(mock3.runtime, {
          initialPlannerInstructionsDelivered: persisted,
        });
        resumedSession.controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "high",
          executorModel: "gemini-4-neon",
          executorEffort: "low",
        });
        yield* resumedSession.runtime.handleSessionUpdate(() => Effect.void);
        yield* resumedSession.runtime.resumeSession("session-1");
        yield* resumedSession.runtime.prompt({ prompt: [{ type: "text", text: "Turn 2" }] });
        const blocks3 = (
          mock3.calls.find((call) => call.type === "prompt")?.detail as {
            blocks?: ReadonlyArray<unknown>;
          }
        )?.blocks;
        expect(blocks3).toHaveLength(1);
      }),
  );

  it.effect(
    "isolates cross-model Executor work in ephemeral runtime so warm Planner session sees 0 model/effort switches",
    () =>
      Effect.gen(function* () {
        const plannerMock = makeMockAcpRuntime([
          {
            chunks: [
              'Plan ready.\n<t3_orchestrator_handoff action="execute">Patch index.ts</t3_orchestrator_handoff>',
            ],
            usage: {
              inputTokens: 1000,
              cachedReadTokens: 980,
              outputTokens: 50,
              totalTokens: 1050,
            },
          },
          {
            chunks: ["Review passed."],
            usage: {
              inputTokens: 1200,
              cachedReadTokens: 1180,
              outputTokens: 30,
              totalTokens: 1230,
            },
          },
        ]);
        const executorMock = makeMockAcpRuntime([
          {
            toolUpdates: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "tc-exec",
                title: "Edit index.ts",
                kind: "edit",
                status: "completed",
              },
            ],
            chunks: ["Patched index.ts and tests pass."],
            usage: { inputTokens: 400, outputTokens: 60, totalTokens: 460 },
          },
        ]);
        const { runtime, controller } = wrapAntigravityOrchestratorRuntime(plannerMock.runtime, {
          createExecutorRuntime: () => Effect.succeed(executorMock.runtime),
        });
        controller.setPair({
          plannerModel: "gemini-4-neon",
          plannerEffort: "high",
          executorModel: "gemini-4-hydrogen",
          executorEffort: "low",
        });
        yield* runtime.handleSessionUpdate(() => Effect.void);
        yield* applyAntigravityModelAndEffort({
          runtime,
          model: "gemini-4-neon",
          effort: "high",
        });
        const setModelBeforeTurn = plannerMock.calls.filter((c) => c.type === "setModel").length;
        const setConfigBeforeTurn = plannerMock.calls.filter(
          (c) => c.type === "setConfigOption",
        ).length;

        const response = yield* runtime.prompt({ prompt: [{ type: "text", text: "Fix bug" }] });

        // Warm Planner session experienced ZERO model or effort switches during execution & review!
        expect(plannerMock.calls.filter((c) => c.type === "setModel")).toHaveLength(
          setModelBeforeTurn,
        );
        expect(plannerMock.calls.filter((c) => c.type === "setConfigOption")).toHaveLength(
          setConfigBeforeTurn,
        );
        const executorPrompts = executorMock.calls.filter((c) => c.type === "prompt");
        expect(executorPrompts).toHaveLength(1);
        expect(executorPrompts[0]?.detail).toMatchObject({
          model: "gemini-4-hydrogen",
          effort: "low",
        });
        const plannerPrompts = plannerMock.calls.filter((c) => c.type === "prompt");
        expect(plannerPrompts).toHaveLength(2);
        const reviewText = (
          plannerPrompts[1]?.detail as { blocks?: ReadonlyArray<{ text?: string }> }
        )?.blocks?.[0]?.text;
        expect(reviewText).toContain("Patched index.ts and tests pass.");
        expect(response.usage?.inputTokens).toBe(2600);
      }),
  );
});
