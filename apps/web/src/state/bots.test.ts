import {
  BotId,
  EnvironmentId,
  type BotListResult,
  type BotWithLiveState,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { createBotListAtoms } from "./bots";

const MAC = EnvironmentId.make("mac");
const ROG = EnvironmentId.make("rog");
const OLD = EnvironmentId.make("old");

function config(bots: boolean) {
  return { environment: { capabilities: { bots } } } as unknown as ServerConfig;
}

function bot(id: string, archivedAt: string | null = null) {
  return { id: BotId.make(id), name: id, archivedAt } as unknown as BotWithLiveState;
}

type LiveResult = AsyncResult.AsyncResult<BotListResult, unknown>;

function makeHarness(input: {
  readonly configs: ReadonlyArray<readonly [EnvironmentId, ServerConfig]>;
  readonly live: ReadonlyArray<readonly [EnvironmentId, LiveResult]>;
}) {
  const live = new Map(input.live);
  const liveAtoms = new Map(
    input.configs.map(([environmentId]) => [
      environmentId,
      Atom.make<LiveResult>(live.get(environmentId) ?? AsyncResult.initial()),
    ]),
  );
  const atoms = createBotListAtoms({
    primaryEnvironmentIdAtom: Atom.make<EnvironmentId | null>(MAC),
    serverConfigsAtom: Atom.make<ReadonlyMap<EnvironmentId, ServerConfig>>(new Map(input.configs)),
    liveAtom: (environmentId) => liveAtoms.get(environmentId)!,
  });
  const registry = AtomRegistry.make();
  return { atoms, registry, liveAtoms };
}

describe("createBotListAtoms", () => {
  it("lists the bots of every connected server that runs bots, the primary's first", () => {
    const { atoms, registry } = makeHarness({
      configs: [
        [ROG, config(true)],
        [OLD, config(false)],
        [MAC, config(true)],
      ],
      live: [
        [ROG, AsyncResult.success({ bots: [bot("r3-manager")] })],
        [MAC, AsyncResult.success({ bots: [bot("hatch")] })],
      ],
    });

    expect(registry.get(atoms.listAtom).map((entry) => [entry.id, entry.environmentId])).toEqual([
      ["hatch", MAC],
      ["r3-manager", ROG],
    ]);
    expect(registry.get(atoms.botEnvironmentIdAtom(BotId.make("r3-manager")))).toBe(ROG);
    expect(registry.get(atoms.botEnvironmentIdAtom(BotId.make("missing")))).toBeNull();
    expect(registry.get(atoms.statusAtom)).toBe("ready");
  });

  it("waits for every server's list before a missing bot counts as gone", () => {
    const { atoms, registry, liveAtoms } = makeHarness({
      configs: [
        [MAC, config(true)],
        [ROG, config(true)],
      ],
      live: [[MAC, AsyncResult.success({ bots: [bot("hatch")] })]],
    });
    registry.subscribe(atoms.statusAtom, () => {});

    expect(registry.get(atoms.statusAtom)).toBe("loading");
    registry.set(liveAtoms.get(ROG)!, AsyncResult.success({ bots: [bot("r3-manager")] }));
    expect(registry.get(atoms.statusAtom)).toBe("ready");
    expect(registry.get(atoms.botEnvironmentIdAtom(BotId.make("r3-manager")))).toBe(ROG);
  });

  it("keeps listing the bots of servers that answered when another one fails", () => {
    const { atoms, registry } = makeHarness({
      configs: [
        [MAC, config(true)],
        [ROG, config(true)],
      ],
      live: [
        [MAC, AsyncResult.failure(Cause.fail(new Error("offline")))],
        [ROG, AsyncResult.success({ bots: [bot("r3-manager")] })],
      ],
    });

    expect(registry.get(atoms.listAtom).map((entry) => entry.id)).toEqual(["r3-manager"]);
    expect(registry.get(atoms.statusAtom)).toBe("ready");
  });

  it("retains archived bots alongside active bots when subscribed with includeArchived", () => {
    const { atoms, registry } = makeHarness({
      configs: [
        [MAC, config(true)],
        [ROG, config(true)],
      ],
      live: [
        [
          MAC,
          AsyncResult.success({
            bots: [bot("hatch"), bot("retired-mac", "2026-04-20T00:00:00.000Z")],
          }),
        ],
        [
          ROG,
          AsyncResult.success({
            bots: [bot("retired-rog", "2026-04-21T00:00:00.000Z")],
          }),
        ],
      ],
    });

    const archived = registry.get(atoms.listAtom).filter((entry) => entry.archivedAt !== null);
    expect(archived.map((entry) => [entry.id, entry.environmentId])).toEqual([
      ["retired-mac", MAC],
      ["retired-rog", ROG],
    ]);
  });
});
