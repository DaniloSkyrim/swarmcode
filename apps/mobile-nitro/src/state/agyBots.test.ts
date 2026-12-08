import {
  BotId,
  EnvironmentId,
  ThreadId,
  type AgyBotPresenceEntry,
  type BotListResult,
  type BotSummary,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Layer from "effect/Layer";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../connection/runtime.ts", () => ({
  connectionAtomRuntime: Atom.runtime(Layer.empty),
  serverConfigOptions: {},
}));

import {
  agyBotsAvailableAtom,
  agyBotsEnvironmentIdsAtom,
  agyBotsR3Environment,
  agyBotsV2AvailableAtom,
  agyBotsV2Environment,
  agyBotsV2EnvironmentIdsAtom,
  applyAgyBotPresenceDelta,
  botEnvironmentIdsKey,
  botRosterKey,
  extractAgyCommandError,
  filterV2EnvironmentIds,
  formatAgyCauseError,
  hasAgyBotsCapability,
  hasAgyBotsV2Capability,
  parseBotRosterKey,
  projectHiveBots,
  unavailableAgyCommandResult,
  type EnvironmentBotsEntry,
} from "./agyBots.ts";

const envA = EnvironmentId.make("env-alpha");
const envB = EnvironmentId.make("env-beta");
const envLegacy = EnvironmentId.make("env-legacy");

function makeBot(
  overrides: Omit<Partial<BotSummary>, "id"> & { readonly id: string; readonly name: string },
): BotSummary {
  const { id, name, ...rest } = overrides;
  return {
    id: BotId.make(id),
    name,
    handle: id,
    rolePrompt: "Research and summarize.",
    identityHash: "0".repeat(64),
    avatar: { kind: "emoji", emoji: "🐝" },
    preferredModelSelection: null,
    defaultRuntimeMode: null,
    assignedProjectIds: [],
    skillNames: [],
    connectedAppIds: [],
    browserProfileId: null,
    mainThreadId: null,
    memoryRoot: "/bots/memory",
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T12:00:00.000Z",
    archivedAt: null,
    identityDrift: false,
    ...rest,
  } as BotSummary;
}

function makePresence(
  botId: string,
  state: AgyBotPresenceEntry["state"],
  lastActivityAt = "2026-04-02T12:00:00.000Z",
): AgyBotPresenceEntry {
  return {
    botId: BotId.make(botId),
    state,
    currentTaskTitle: null,
    currentToolLabel: null,
    progressPercent: null,
    activeRoutineId: null,
    activeRoutineName: null,
    activeSwarmIds: [],
    activeThreadId: null,
    paused: false,
    pendingNeedsYouCount: state === "waiting_approval" ? 1 : 0,
    budgetStatus: "ok",
    activeModelLabel: null,
    failoverActive: false,
    blockedReason: null,
    lastActivityAt,
  } as AgyBotPresenceEntry;
}

describe("agyBots capability and key helpers", () => {
  it("detects R3 bots and Bots v2 capabilities from both serverConfig and presentation shapes", () => {
    expect(hasAgyBotsCapability(null)).toBe(false);
    expect(hasAgyBotsCapability(undefined)).toBe(false);
    expect(hasAgyBotsV2Capability(null)).toBe(false);

    const legacyPresentation = {
      serverConfig: { environment: { capabilities: { bots: true, agyBotsSwarmV2: false } } },
    };
    expect(hasAgyBotsCapability(legacyPresentation)).toBe(true);
    expect(hasAgyBotsV2Capability(legacyPresentation)).toBe(false);

    const v2ServerConfig = {
      environment: { capabilities: { bots: true, agyBotsSwarmV2: true } },
    };
    expect(hasAgyBotsCapability(v2ServerConfig)).toBe(true);
    expect(hasAgyBotsV2Capability(v2ServerConfig)).toBe(true);
  });

  it("produces deterministic deduped environment keys", () => {
    expect(botEnvironmentIdsKey([])).toBe("[]");
    expect(botEnvironmentIdsKey([envB, envA, envB])).toBe(botEnvironmentIdsKey([envA, envB]));
  });

  it("round-trips bot roster keys and rejects malformed keys", () => {
    const botId = BotId.make("bot-scout");
    const key = botRosterKey(envA, botId);
    expect(key).toBe("env-alpha:bot-scout");
    expect(parseBotRosterKey(key)).toEqual({ environmentId: envA, botId });

    expect(parseBotRosterKey("")).toBeNull();
    expect(parseBotRosterKey(":bot-only")).toBeNull();
    expect(parseBotRosterKey("env-only:")).toBeNull();
    expect(parseBotRosterKey("no-separator")).toBeNull();
  });

  it("filters requested environment IDs against V2-capable environments without duplicates", () => {
    const supported = [envA, envB];
    expect(filterV2EnvironmentIds(undefined, supported)).toEqual([envA, envB]);
    expect(filterV2EnvironmentIds([envLegacy, envB, envA, envB], supported)).toEqual([envB, envA]);
    expect(filterV2EnvironmentIds([envLegacy], supported)).toEqual([]);
  });
});

describe("agyBots Hive projection and error helpers", () => {
  it("projects multi-env bots with V2 presence override, legacy fallback, archive filtering, and canonical sorting", () => {
    const idleBot = makeBot({
      id: "bot-idle",
      name: "Alpha Idle",
      updatedAt: "2026-04-02T10:00:00.000Z",
    });
    const workingBot = makeBot({
      id: "bot-working",
      name: "Beta Working",
      updatedAt: "2026-04-02T11:00:00.000Z",
    });
    const waitingBot = makeBot({
      id: "bot-waiting",
      name: "Gamma Waiting",
      updatedAt: "2026-04-02T09:00:00.000Z",
    });
    const archivedBot = makeBot({
      id: "bot-archived",
      name: "Delta Archived",
      archivedAt: "2026-04-01T15:00:00.000Z",
    });
    const legacyBot = makeBot({
      id: "bot-legacy",
      name: "Epsilon Legacy",
      mainThreadId: ThreadId.make("thread-legacy-main"),
      updatedAt: "2026-04-02T08:00:00.000Z",
    });

    const across: EnvironmentBotsEntry[] = [
      {
        environmentId: envA,
        result: AsyncResult.success<BotListResult, unknown>({
          bots: [idleBot, workingBot, waitingBot, archivedBot],
        }),
      },
      {
        environmentId: envLegacy,
        result: AsyncResult.success<BotListResult, unknown>({
          bots: [legacyBot],
        }),
      },
      {
        environmentId: envB,
        result: AsyncResult.initial(true),
      },
    ];

    const presenceByEnvironment = new Map<EnvironmentId, ReadonlyMap<BotId, AgyBotPresenceEntry>>([
      [
        envA,
        new Map<BotId, AgyBotPresenceEntry>([
          [idleBot.id, makePresence("bot-idle", "idle")],
          [workingBot.id, makePresence("bot-working", "working")],
          [waitingBot.id, makePresence("bot-waiting", "waiting_approval")],
        ]),
      ],
    ]);

    const projected = projectHiveBots({
      across,
      presenceByEnvironment,
      fallbackThreads: [
        {
          id: ThreadId.make("thread-legacy-main"),
          environmentId: envLegacy,
          lineage: {
            parentThreadId: null,
            rootThreadId: ThreadId.make("thread-legacy-main"),
            relationshipToParent: null,
          },
          delegatedFrom: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          runtime: { status: "running", updatedAt: "2026-04-02T12:30:00.000Z" } as never,
          blockedOnThreadWait: false,
          connectionPhase: "connected",
          remoteWorking: false,
          latestRun: null,
          archivedAt: null,
          title: "Legacy main thread",
          updatedAt: "2026-04-02T12:30:00.000Z",
        },
      ],
    });

    expect(projected.map((entry) => entry.id)).not.toContain(archivedBot.id);
    // Waiting-approval bots always rank first, followed by working bots, then idle bots.
    expect(projected[0]?.id).toBe(waitingBot.id);
    expect(projected[0]?.presence.state).toBe("waiting_approval");
    expect(projected[0]?.key).toBe(botRosterKey(envA, waitingBot.id));

    const workingIndex = projected.findIndex((entry) => entry.id === workingBot.id);
    const idleIndex = projected.findIndex((entry) => entry.id === idleBot.id);
    expect(workingIndex).toBeGreaterThan(0);
    expect(workingIndex).toBeLessThan(idleIndex);

    const legacyEntry = projected.find((entry) => entry.id === legacyBot.id);
    expect(legacyEntry?.presence.source).toBe("fallback");
    expect(legacyEntry?.presence.state).toBe("working");

    const withArchived = projectHiveBots({
      across,
      presenceByEnvironment,
      includeArchived: true,
    });
    expect(withArchived.map((entry) => entry.id)).toContain(archivedBot.id);
  });

  it("applies server presence deltas and formats guard failures cleanly", async () => {
    const initial = applyAgyBotPresenceDelta(new Map(), {
      fullSnapshot: true,
      entries: [makePresence("bot-1", "working")],
      removedBotIds: [],
    });
    expect(initial.get(BotId.make("bot-1"))?.state).toBe("working");

    const removed = applyAgyBotPresenceDelta(initial, {
      fullSnapshot: false,
      entries: [],
      removedBotIds: [BotId.make("bot-1")],
    });
    expect(removed.size).toBe(0);

    const blocked = await unavailableAgyCommandResult<string>("Bots v2 unavailable");
    expect(blocked._tag).toBe("Failure");
    expect(extractAgyCommandError(blocked)).toBe("Bots v2 unavailable");
    expect(extractAgyCommandError(AsyncResult.success("ok"))).toBeNull();
    expect(formatAgyCauseError(Cause.fail(new Error("boom")), "fallback")).toBe("boom");
    expect(formatAgyCauseError(Cause.fail("non-error"), "fallback")).toBe("fallback");
  });
});

describe("agyBots atom and command wiring", () => {
  it("exposes complete R3 and Bots v2 environment atoms and guarded commands", () => {
    // R3 atoms & commands
    expect(typeof agyBotsR3Environment.live).toBe("function");
    expect(typeof agyBotsR3Environment.get).toBe("function");
    expect(typeof agyBotsR3Environment.settings).toBe("function");
    expect(typeof agyBotsR3Environment.memory).toBe("function");
    expect(typeof agyBotsR3Environment.memoryFile).toBe("function");
    expect(typeof agyBotsR3Environment.playbooks).toBe("function");
    expect(typeof agyBotsR3Environment.connectedAppsCatalog).toBe("function");
    expect(typeof agyBotsR3Environment.connectedAppSetupRecipe).toBe("function");

    const r3Commands = [
      agyBotsR3Environment.create,
      agyBotsR3Environment.update,
      agyBotsR3Environment.delete,
      agyBotsR3Environment.ensureMainThread,
      agyBotsR3Environment.writeMemoryFile,
      agyBotsR3Environment.deleteMemoryFile,
      agyBotsR3Environment.savePlaybook,
      agyBotsR3Environment.deletePlaybook,
      agyBotsR3Environment.configureConnectedApp,
      agyBotsR3Environment.testConnectedApp,
      agyBotsR3Environment.workflowStart,
      agyBotsR3Environment.workflowStop,
      agyBotsR3Environment.updateSettings,
      agyBotsR3Environment.moveThreadToMachine,
    ];
    for (const command of r3Commands) {
      expect(typeof command.run).toBe("function");
      expect(typeof command.permissionAtom).toBe("function");
    }

    // V2 atoms & commands
    expect(typeof agyBotsV2Environment.presence).toBe("function");
    expect(typeof agyBotsV2Environment.profile).toBe("function");
    expect(typeof agyBotsV2Environment.archetypes).toBe("function");
    expect(typeof agyBotsV2Environment.structuredMemory).toBe("function");
    expect(typeof agyBotsV2Environment.playbookVersions).toBe("function");
    expect(typeof agyBotsV2Environment.triggers).toBe("function");
    expect(typeof agyBotsV2Environment.auditTrail).toBe("function");
    expect(typeof agyBotsV2Environment.spaces).toBe("function");
    expect(typeof agyBotsV2Environment.spaceDetail).toBe("function");
    expect(typeof agyBotsV2Environment.readSpaceArtifact).toBe("function");

    const v2Commands = [
      agyBotsV2Environment.updateProfile,
      agyBotsV2Environment.hatchArchetype,
      agyBotsV2Environment.upsertMemory,
      agyBotsV2Environment.pinMemory,
      agyBotsV2Environment.deleteMemory,
      agyBotsV2Environment.bulkCleanupMemory,
      agyBotsV2Environment.savePlaybookVersion,
      agyBotsV2Environment.rollbackPlaybook,
      agyBotsV2Environment.upsertTrigger,
      agyBotsV2Environment.deleteTrigger,
      agyBotsV2Environment.runTriggerNow,
      agyBotsV2Environment.runControl,
      agyBotsV2Environment.updateWorkflowSteps,
      agyBotsV2Environment.replayWorkflow,
      agyBotsV2Environment.upsertSpace,
      agyBotsV2Environment.deleteSpace,
      agyBotsV2Environment.writeSpaceArtifact,
      agyBotsV2Environment.deleteSpaceArtifact,
      agyBotsV2Environment.escalateToSwarm,
    ];
    for (const command of v2Commands) {
      expect(typeof command.run).toBe("function");
      expect(typeof command.permissionAtom).toBe("function");
    }

    // Derived capability atoms are readable via AtomRegistry
    const registry = AtomRegistry.make();
    expect(registry.get(agyBotsEnvironmentIdsAtom)).toEqual([]);
    expect(registry.get(agyBotsV2EnvironmentIdsAtom)).toEqual([]);
    expect(registry.get(agyBotsAvailableAtom(envA))).toBe(false);
    expect(registry.get(agyBotsV2AvailableAtom(envA))).toBe(false);
  });
});
