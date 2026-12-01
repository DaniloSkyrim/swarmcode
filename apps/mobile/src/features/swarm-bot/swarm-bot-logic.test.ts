import {
  ProviderInstanceId,
  type BotConnectedAppCatalogEntryContract,
  type ServerConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botMonogram,
  botStatusLine,
  formatBotRuntimeMode,
  isValidBotHandle,
  orderBotConnectedApps,
  resolveBotModelSummary,
  slugifyBotHandle,
  toggleBotConnectedAppId,
} from "./swarm-bot-logic";

const idle = {
  activity: "idle",
  activeThreadsCount: 0,
  unreadCount: 0,
  pendingApprovalsCount: 0,
  pendingQuestionsCount: 0,
  archivedAt: null,
} as const;

describe("slugifyBotHandle", () => {
  it("suggests a handle the server accepts", () => {
    const handle = slugifyBotHandle("  Revisão de Código!! ");
    expect(handle).toBe("revisao-de-codigo");
    expect(isValidBotHandle(handle)).toBe(true);
  });

  it("stays within 32 characters without a trailing dash", () => {
    const handle = slugifyBotHandle("a".repeat(31) + " bee");
    expect(handle.length).toBeLessThanOrEqual(32);
    expect(handle.endsWith("-")).toBe(false);
  });
});

describe("botMonogram", () => {
  it("takes the first letters of two words, or two letters of one", () => {
    expect(botMonogram("Release captain")).toBe("RC");
    expect(botMonogram("hatch")).toBe("HA");
    expect(botMonogram("   ")).toBe("B");
  });
});

describe("botStatusLine", () => {
  it("leads with what waits on the user", () => {
    expect(botStatusLine({ ...idle, activity: "needs_approval", pendingApprovalsCount: 1 })).toBe(
      "Needs your approval",
    );
    expect(botStatusLine({ ...idle, activity: "needs_input", pendingQuestionsCount: 3 })).toBe(
      "Has 3 questions for you",
    );
  });

  it("counts threads and updates", () => {
    expect(botStatusLine({ ...idle, activity: "working", activeThreadsCount: 2 })).toBe(
      "Working in 2 threads",
    );
    expect(botStatusLine({ ...idle, unreadCount: 1 })).toBe("1 update");
    expect(botStatusLine(idle)).toBe("Resting");
    expect(botStatusLine({ ...idle, archivedAt: "2026-11-28T00:00:00.000Z" })).toBe("Archived");
  });
});

describe("formatBotRuntimeMode", () => {
  it("formats workspace default and each runtime mode cleanly", () => {
    expect(formatBotRuntimeMode(null)).toBe("Workspace default");
    expect(formatBotRuntimeMode("approval-required")).toBe("Supervised");
    expect(formatBotRuntimeMode("auto-accept-edits")).toBe("Auto-accept edits");
    expect(formatBotRuntimeMode("auto")).toBe("Auto");
    expect(formatBotRuntimeMode("full-access")).toBe("Full access");
  });
});

describe("resolveBotModelSummary", () => {
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const codexId = ProviderInstanceId.make("codex");
  const serverConfig = {
    providers: [
      {
        instanceId: claudeId,
        driver: "claudeAgent",
        displayName: "Claude",
        models: [{ slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }],
      },
      {
        instanceId: codexId,
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-5.4", name: "GPT-5.4" }],
      },
    ],
    settings: {
      providerInstances: {},
      defaultModelSelection: { instanceId: codexId, model: "gpt-5.4" },
    },
  } as unknown as ServerConfig;

  it("prefers the bot's own model override over hive and workspace defaults", () => {
    expect(
      resolveBotModelSummary({
        preferredModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
        globalDefaultModelSelection: { instanceId: codexId, model: "gpt-5.4" },
        serverConfig,
      }),
    ).toEqual({
      label: "Claude Sonnet 4.6",
      detail: "Bot override · Claude",
      source: "bot",
    });
  });

  it("falls back to hive default, then workspace default, then generic fallback", () => {
    expect(
      resolveBotModelSummary({
        preferredModelSelection: null,
        globalDefaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-6" },
        serverConfig,
      }),
    ).toEqual({
      label: "Claude Sonnet 4.6",
      detail: "Hive default · Claude",
      source: "hive",
    });

    expect(
      resolveBotModelSummary({
        preferredModelSelection: null,
        globalDefaultModelSelection: null,
        serverConfig,
      }),
    ).toEqual({
      label: "GPT-5.4",
      detail: "Workspace default · Codex",
      source: "workspace",
    });

    expect(
      resolveBotModelSummary({
        preferredModelSelection: null,
        globalDefaultModelSelection: null,
        serverConfig: null,
      }),
    ).toEqual({
      label: "Default model",
      detail: "Workspace default",
      source: "workspace",
    });
  });
});

describe("connected apps ordering and toggling", () => {
  const makeApp = (
    id: string,
    name: string,
    status: BotConnectedAppCatalogEntryContract["status"],
  ): BotConnectedAppCatalogEntryContract => ({
    id,
    name,
    category: "developer",
    description: `${name} integration`,
    icon: "plug",
    authKind: "mcp",
    setupHint: "Configure on host",
    defaultScope: "read",
    status,
  });

  it("sorts granted apps first, then by connection health and name", () => {
    const catalog = [
      makeApp("notion", "Notion", "needs_config"),
      makeApp("slack", "Slack", "available"),
      makeApp("github", "GitHub", "connected"),
      makeApp("linear", "Linear", "needs_config"),
    ];
    const ordered = orderBotConnectedApps(catalog, ["linear"]);
    expect(ordered.map((row) => `${row.entry.id}:${row.granted}`)).toEqual([
      "linear:true",
      "github:false",
      "slack:false",
      "notion:false",
    ]);
  });

  it("toggles granted app IDs without duplicates", () => {
    expect(toggleBotConnectedAppId(["github", "slack"], "github", true)).toEqual([
      "slack",
      "github",
    ]);
    expect(toggleBotConnectedAppId(["github", "slack"], "linear", true)).toEqual([
      "github",
      "slack",
      "linear",
    ]);
    expect(toggleBotConnectedAppId(["github", "slack"], "github", false)).toEqual(["slack"]);
  });
});
