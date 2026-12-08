import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3AcpStaticSystemPrompt,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(t3OrchestrationSystemPrompt(true, true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(t3OrchestrationSystemPrompt(true, false), "## T3 Code devices");
    assert.isUndefined(t3OrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## T3 Code devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = { interactionMode: "default", hasT3Mcp: true, hasDeviceTools: false } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

  it("instructs deferred-proxy ACP sessions to re-deliver instructions on exposure switch", () => {
    const base = { interactionMode: "default", hasT3Mcp: true, hasDeviceTools: false } as const;
    const proxy = { ...base, toolExposure: "deferred-proxy" as const };
    const text = t3AcpPromptWithInstructions({ prompt: "Open preview.", state: proxy });
    assert.include(text, "tool_search");
    assert.include(text, "tool_call");

    // Switching exposure mode triggers re-delivery; identical state skips.
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Next.", state: proxy, previousState: proxy }),
      "Next.",
    );
    assert.include(
      t3AcpPromptWithInstructions({ prompt: "Next.", state: proxy, previousState: base }),
      "tool_call",
    );
  });

  it("emits compact swarm-member instructions across ACP, Prompt, and System helpers without changing non-swarm output", () => {
    const baseState = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
    } as const;
    const regularAcp = t3AcpPromptWithInstructions({ prompt: "Do work.", state: baseState });
    const swarmAcp = t3AcpPromptWithInstructions({
      prompt: "Do work.",
      state: { ...baseState, isSwarmMember: true },
    });
    assert.isBelow(swarmAcp.length, regularAcp.length);
    assert.include(swarmAcp, "`t3_swarm`");
    assert.notInclude(swarmAcp, "## T3 Code browser");
    assert.notInclude(swarmAcp, "Visuals and preview");

    const regularProxy = t3AcpPromptWithInstructions({
      prompt: "Do work.",
      state: { ...baseState, toolExposure: "deferred-proxy" },
    });
    const swarmProxy = t3AcpPromptWithInstructions({
      prompt: "Do work.",
      state: { ...baseState, toolExposure: "deferred-proxy", isSwarmMember: true },
    });
    assert.isBelow(swarmProxy.length, regularProxy.length);
    assert.include(swarmProxy, "tool_search");
    assert.include(swarmProxy, "tool_call");
    assert.notInclude(swarmProxy, "delegate_task");

    const regularPrompt = t3OrchestrationPrompt({
      prompt: "Do work.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
    });
    const swarmPrompt = t3OrchestrationPrompt({
      prompt: "Do work.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      isSwarmMember: true,
    });
    assert.isBelow(swarmPrompt.length, regularPrompt.length);
    assert.notInclude(swarmPrompt, "Visuals and preview");

    const regularSys = t3OrchestrationSystemPrompt(true, false)!;
    const swarmSys = t3OrchestrationSystemPrompt(true, false, true)!;
    assert.isBelow(swarmSys.length, regularSys.length);
    assert.include(swarmSys, "swarm worker");
  });

  it("emits only mode delta in user turns when static instructions live in native system prompt", () => {
    const staticRegular = t3AcpStaticSystemPrompt({
      hasT3Mcp: true,
      hasDeviceTools: false,
      toolExposure: "deferred-proxy",
    });
    assert.include(staticRegular, "## T3 Code orchestration");
    assert.include(staticRegular, "tool_call({ name, arguments })");

    const staticSwarm = t3AcpStaticSystemPrompt({
      hasT3Mcp: true,
      hasDeviceTools: false,
      toolExposure: "deferred-proxy",
      isSwarmMember: true,
    });
    assert.include(staticSwarm, "## T3 Code swarm worker");
    assert.notInclude(staticSwarm, "## T3 Code browser");

    const turnPrompt = t3AcpPromptWithInstructions({
      prompt: "Run checks.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        toolExposure: "deferred-proxy",
        staticInstructionsInSystemPrompt: true,
      },
    });
    assert.include(turnPrompt, "## T3 Code interaction mode: Default");
    assert.notInclude(turnPrompt, "## T3 Code orchestration");
    assert.notInclude(turnPrompt, "tool_call({ name, arguments })");
  });

  it("omits ACP CLI fallback instructions for deferred-proxy HTTP MCP and teaches delegate reuse", () => {
    const httpProxyStatic = t3AcpStaticSystemPrompt({
      hasT3Mcp: true,
      hasDeviceTools: false,
      toolExposure: "deferred-proxy",
      mcpOverHttp: true,
    });
    assert.notInclude(httpProxyStatic, "ACP fallback");
    assert.include(httpProxyStatic, "continueTaskId");
    assert.include(httpProxyStatic, "forkFromParent");

    const nonHttpProxyStatic = t3AcpStaticSystemPrompt({
      hasT3Mcp: true,
      hasDeviceTools: false,
      toolExposure: "deferred-proxy",
      mcpOverHttp: false,
    });
    assert.include(nonHttpProxyStatic, "ACP fallback");
  });
});
