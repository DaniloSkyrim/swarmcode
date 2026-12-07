import { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  chooseVoiceDestination,
  dispatchVoiceTranscript,
  extractInsertedTranscript,
  formatVoiceDispatchDestinationLabel,
  parseActiveSwarmKey,
  resetVoiceDispatchDestination,
  selectVoiceDispatchDestination,
  voiceDispatchDestinationAtom,
  voiceGrantAtom,
  voiceRouteAtom,
  type VoiceDispatchDependencies,
} from "./voiceDestination";
import { readVoiceGrant } from "./voiceGrantStorage";

const mocks = vi.hoisted(() => ({
  read: vi.fn<() => Promise<string | null>>(async () => null),
  write: vi.fn(),
  markerRead: vi.fn<() => string>(),
  markerWrite: vi.fn<(id: string) => void>(),
  probe: vi.fn(),
  fetch: vi.fn<typeof fetch>(),
}));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ decodeRecording: async () => new Uint8Array([0, 0]) }),
}));
vi.mock("expo/fetch", () => ({ fetch: mocks.fetch }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "file:///app/" },
  File: class {
    textSync = mocks.markerRead;
    writeSync = mocks.markerWrite;
    write(id: string) {
      return Promise.resolve().then(() => mocks.markerWrite(id));
    }
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: mocks.read,
  setItem: mocks.write,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
}));
vi.mock("../../lib/uuid", () => {
  let nextGrant = 0;
  return { uuidv4: () => `test-grant-${++nextGrant}` };
});
vi.mock("../../lib/protectedData", () => ({ whenProtectedDataAvailable: async () => {} }));
vi.mock("../../connection/runtime", async () => ({
  connectionAtomRuntime: Atom.runtime((await import("effect/http")).FetchHttpClient.layer),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationAtom: Atom.family((id: string) => {
      mocks.probe(id);
      return Atom.make({
        connection: { phase: id === "offline" ? "offline" : "connected" },
        serverConfig: {
          environment: {
            capabilities: { voiceTranscription: true, cloudVoiceTranscription: true },
          },
        },
      });
    }),
  },
}));
vi.mock("../../state/session", async () => {
  const Option = await import("effect/Option");
  return {
    environmentSession: {
      preparedConnectionValueAtom: Atom.family((environmentId: string) =>
        Atom.make(
          Option.some({
            environmentId,
            httpBaseUrl: `https://${environmentId}.test`,
            httpAuthorization: { _tag: "Bearer", token: "fixture" },
          }),
        ),
      ),
      sessionStateAtom: Atom.family((_id: string) => Atom.make(true)),
    },
    sessionHasScope: () => true,
  };
});

it.each(["secure store", "marker"])(
  "revokes across restarts when writing the %s fails",
  async (failedStore) => {
    let saved: string | null = null;
    let marker = "";
    mocks.read.mockImplementation(async () => saved);
    mocks.write.mockImplementation((_key: string, value: string) => {
      saved = value;
    });
    mocks.markerRead.mockImplementation(() => marker);
    mocks.markerWrite.mockImplementation((id) => {
      marker = id;
    });
    const host = EnvironmentId.make("my-server");
    try {
      chooseVoiceDestination(host);
      expect(marker).toBe(appAtomRegistry.get(voiceGrantAtom)?.id);
      expect((await readVoiceGrant())?.destination.environmentId).toBe(host);
      mocks.markerRead.mockReturnValueOnce("");
      expect(await readVoiceGrant()).toBeNull();
      const old = { saved, marker };
      const failedWrite = failedStore === "secure store" ? mocks.write : mocks.markerWrite;
      failedWrite.mockImplementationOnce(() => {
        throw new Error("storage unavailable");
      });
      chooseVoiceDestination(null);
      expect(failedStore === "secure store" ? saved : marker).toBe(
        failedStore === "secure store" ? old.saved : old.marker,
      );
      expect(await readVoiceGrant()).toBeNull();
      chooseVoiceDestination(host);
      failedWrite.mockImplementationOnce(() => {
        throw new Error("storage unavailable");
      });
      expect(() => chooseVoiceDestination(EnvironmentId.make("other-host"))).toThrow();
      expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
      expect(await readVoiceGrant()).toBeNull();
    } finally {
      mocks.read.mockReset();
      mocks.write.mockReset();
      mocks.markerRead.mockReset();
      mocks.markerWrite.mockReset();
      appAtomRegistry.reset();
    }
  },
);

it("keeps local as the default and never reuses consent for an offline or reselected host", async () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    expect(mocks.probe).not.toHaveBeenCalled();
    chooseVoiceDestination(EnvironmentId.make("offline"));
    expect(appAtomRegistry.get(voiceRouteAtom)).toEqual({ transcriber: null });
    const host = EnvironmentId.make("my-server");
    chooseVoiceDestination(host);
    const first = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    expect(first).toBeTruthy();
    chooseVoiceDestination(null);
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    chooseVoiceDestination(host);
    const current = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    await expect(first!.prepare({ signal: new AbortController().signal })).rejects.toThrow(
      "Your transcription choice changed.",
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json({
          supported: true,
          state: "ready",
          modelId: "fixture",
          model: "Fixture",
          size: 1,
          supportsStreaming: false,
          supportsTranslation: false,
          acceleration: "cpu",
          modelUnloadTimeout: "never",
          gpuDevices: [],
          benchmarkTier: "cpu",
        }),
      )
      .mockResolvedValueOnce(Response.json({ text: "hello" }));
    const options = { signal: new AbortController().signal };
    const recording = await current!.prepare(options);
    await expect(recording.transcribe("file:///voice.m4a", options)).resolves.toBe("hello");
    expect(mocks.fetch.mock.calls.map(([url, init]) => [String(url), init?.redirect])).toEqual([
      ["https://my-server.test/api/voice/status", "error"],
      ["https://my-server.test/api/voice/transcribe", "error"],
    ]);
    chooseVoiceDestination(host, "openai");
    const cloud = appAtomRegistry.get(voiceRouteAtom)!.transcriber!;
    mocks.fetch.mockResolvedValueOnce(Response.json({ openai: false, xai: true }));
    const missingKey = await cloud.prepare(options);
    await expect(missingKey.start?.("file:///voice.m4a", options)).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("Add your OpenAI API key"),
    });
    mocks.fetch.mockResolvedValueOnce(Response.json({ openai: true, xai: true }));
    const recorded = await cloud.prepare(options);
    chooseVoiceDestination(host, "xai");
    await expect(recorded.transcribe("file:///voice.m4a", options)).rejects.toThrow(
      "Your transcription choice changed.",
    );
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ openai: true, xai: true }))
      .mockResolvedValueOnce(Response.json({ text: "cloud" }));
    const next = await appAtomRegistry.get(voiceRouteAtom)!.transcriber!.prepare(options);
    await expect(next.transcribe("file:///voice.m4a", options)).resolves.toBe("cloud");
    mocks.fetch.mockResolvedValueOnce(
      Response.json(
        {
          _tag: "CloudSpeechError",
          provider: "xai",
          reason: "rejected-key",
        },
        { status: 422 },
      ),
    );
    await expect(next.transcribe("file:///voice.m4a", options)).rejects.toMatchObject({
      _tag: "VoiceTranscriptionError",
      code: "transcription-failed",
      message: expect.stringContaining("rejected this API key"),
    });
    expect(mocks.fetch.mock.calls.slice(2).map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/api/voice/cloud/keys",
      "/api/voice/cloud/keys",
      "/api/voice/cloud/keys",
      "/api/voice/cloud/xai/transcribe",
      "/api/voice/cloud/xai/transcribe",
    ]);
    // OpenRouter without a model is no destination; with one, the exact id travels with the audio.
    chooseVoiceDestination(host, "openrouter");
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    chooseVoiceDestination(host, "openrouter", "acme/transcribe-1");
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ openai: true, xai: true, openrouter: true }))
      .mockResolvedValueOnce(Response.json({ text: "routed" }));
    const routed = await appAtomRegistry.get(voiceRouteAtom)!.transcriber!.prepare(options);
    await expect(routed.transcribe("file:///voice.m4a", options)).resolves.toBe("routed");
    const upload = new URL(String(mocks.fetch.mock.lastCall![0]));
    expect(upload.pathname).toBe("/api/voice/cloud/openrouter/transcribe");
    expect(upload.searchParams.get("model")).toBe("acme/transcribe-1");
    const failWrite = () => {
      throw new Error("Device storage is unavailable");
    };
    mocks.markerWrite.mockImplementationOnce(failWrite);
    mocks.write.mockImplementationOnce(failWrite);
    expect(() => chooseVoiceDestination(null)).toThrow("Device storage is unavailable");
    expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
    await expect(current!.prepare(options)).rejects.toThrow("Your transcription choice changed.");
  } finally {
    unmount();
    appAtomRegistry.reset();
  }
});

describe("voice-to-bot and voice-to-swarm dispatch", () => {
  it("tracks selected dispatch destination and formats labels cleanly", () => {
    try {
      resetVoiceDispatchDestination();
      expect(appAtomRegistry.get(voiceDispatchDestinationAtom)).toEqual({
        kind: "active_thread",
      });
      expect(
        formatVoiceDispatchDestinationLabel(
          appAtomRegistry.get(voiceDispatchDestinationAtom),
          "Draft",
        ),
      ).toBe("Draft");

      const botDest = {
        kind: "bot" as const,
        environmentId: EnvironmentId.make("env-1"),
        botId: BotId.make("bot-1"),
        botName: "ReleaseBee",
        mainThreadId: ThreadId.make("thread-bot-1"),
      };
      selectVoiceDispatchDestination(botDest);
      expect(appAtomRegistry.get(voiceDispatchDestinationAtom)).toEqual(botDest);
      expect(formatVoiceDispatchDestinationLabel(botDest, "Draft")).toBe("@ReleaseBee");

      const swarmDest = {
        kind: "swarm" as const,
        environmentId: EnvironmentId.make("env-1"),
        threadId: ThreadId.make("thread-swarm-1"),
        swarmTitle: "Checkout Fix Swarm",
      };
      selectVoiceDispatchDestination(swarmDest);
      expect(formatVoiceDispatchDestinationLabel(swarmDest, "Draft")).toBe("Checkout Fix Swarm");

      expect(extractInsertedTranscript("hello ", "hello deploy now")).toBe("deploy now");
      expect(extractInsertedTranscript("", "  ship it  ")).toBe("ship it");
    } finally {
      resetVoiceDispatchDestination();
    }
  });

  it("dispatches transcripts directly to a bot mainThreadId (ensuring one if missing)", async () => {
    const envId = EnvironmentId.make("env-1");
    const botId = BotId.make("bot-1");
    const mainThreadId = ThreadId.make("thread-bot-main");
    const ensuredThreadId = ThreadId.make("thread-bot-ensured");
    const deps: VoiceDispatchDependencies = {
      ensureBotMainThread: vi.fn(async () => ensuredThreadId),
      sendBotTurn: vi.fn(async () => true),
      postToSwarm: vi.fn(async () => true),
    };

    const activeResult = await dispatchVoiceTranscript({
      destination: { kind: "active_thread" },
      text: "ignored",
      deps,
    });
    expect(activeResult).toEqual({ dispatched: false, reason: "active_thread" });

    const directBotResult = await dispatchVoiceTranscript({
      destination: {
        kind: "bot",
        environmentId: envId,
        botId,
        botName: "OpsBee",
        mainThreadId,
      },
      text: "  Check production latency  ",
      deps,
    });
    expect(directBotResult).toEqual({
      dispatched: true,
      target: "bot",
      environmentId: envId,
      threadId: mainThreadId,
    });
    expect(deps.ensureBotMainThread).not.toHaveBeenCalled();
    expect(deps.sendBotTurn).toHaveBeenCalledWith({
      environmentId: envId,
      threadId: mainThreadId,
      text: "Check production latency",
    });

    const ensuredBotResult = await dispatchVoiceTranscript({
      destination: {
        kind: "bot",
        environmentId: envId,
        botId,
        botName: "OpsBee",
        mainThreadId: null,
      },
      text: "Run smoke suite",
      deps,
    });
    expect(ensuredBotResult).toEqual({
      dispatched: true,
      target: "bot",
      environmentId: envId,
      threadId: ensuredThreadId,
    });
    expect(deps.ensureBotMainThread).toHaveBeenCalledWith(envId, botId);
    expect(deps.sendBotTurn).toHaveBeenLastCalledWith({
      environmentId: envId,
      threadId: ensuredThreadId,
      text: "Run smoke suite",
    });
  });

  it("dispatches transcripts directly to an active swarm board via postToSwarm", async () => {
    const envId = EnvironmentId.make("env-1");
    const swarmThreadId = ThreadId.make("thread-swarm-coord");
    const deps: VoiceDispatchDependencies = {
      ensureBotMainThread: vi.fn(async () => null),
      sendBotTurn: vi.fn(async () => true),
      postToSwarm: vi.fn(async () => true),
    };

    const result = await dispatchVoiceTranscript({
      destination: {
        kind: "swarm",
        environmentId: envId,
        threadId: swarmThreadId,
        swarmTitle: "Release Swarm",
        channel: "ops",
      },
      text: "@reviewer please verify the migration",
      deps,
    });

    expect(result).toEqual({
      dispatched: true,
      target: "swarm",
      environmentId: envId,
      threadId: swarmThreadId,
    });
    expect(deps.postToSwarm).toHaveBeenCalledWith({
      environmentId: envId,
      threadId: swarmThreadId,
      text: "@reviewer please verify the migration",
      channel: "ops",
    });
  });

  it("parses activeSwarms keys safely when EnvironmentId or ThreadId contain colons", () => {
    const shortEnv = EnvironmentId.make("remote");
    const colonEnv = EnvironmentId.make("remote:prod:us-east-1");
    const known = [shortEnv, colonEnv];

    expect(parseActiveSwarmKey("remote:prod:us-east-1:thread-swarm-1", known)).toEqual({
      environmentId: colonEnv,
      threadId: ThreadId.make("thread-swarm-1"),
    });
    expect(parseActiveSwarmKey("remote:prod:us-east-1:thread:nested:42", known)).toEqual({
      environmentId: colonEnv,
      threadId: ThreadId.make("thread:nested:42"),
    });
    expect(parseActiveSwarmKey("remote:thread-2", known)).toEqual({
      environmentId: shortEnv,
      threadId: ThreadId.make("thread-2"),
    });
    expect(parseActiveSwarmKey("remote:prod:us-east-1:", known)).toBeNull();
    expect(parseActiveSwarmKey("unknown:thread-1", known)).toBeNull();
  });
});
