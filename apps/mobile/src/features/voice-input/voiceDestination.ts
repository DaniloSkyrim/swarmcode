import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  MessageId,
  type BotId,
  type CloudSpeechModelId,
  type CloudSpeechProvider,
  type EnvironmentId,
  ThreadId,
  type VoiceTranscriptionDestination,
} from "@t3tools/contracts";
import {
  getEnvironmentSpeechModels,
  getCloudSpeechKeys,
  getCloudSpeechModels,
  requireCloudSpeechKey,
  transcribeCloudPcm,
  getEnvironmentSpeechStatus,
  transcribeEnvironmentPcm,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import { FetchHttpClient, type HttpClient } from "effect/http";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import { fetch as expoFetch } from "expo/fetch";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession, sessionHasScope } from "../../state/session";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { createEnvironmentTranscriber } from "./environmentTranscriber";
import { readVoiceGrant, writeVoiceGrant, type VoiceGrant } from "./voiceGrantStorage";

const storedGrant = Atom.make(Effect.promise(readVoiceGrant)).pipe(Atom.keepAlive);
const choice = Atom.make<VoiceGrant | null | undefined>(undefined).pipe(Atom.keepAlive);
export const voiceGrantAtom = Atom.make((get) => {
  const chosen = get(choice);
  if (chosen !== undefined) return chosen;
  return AsyncResult.getOrElse(get(storedGrant), () => null);
});

let choiceRevision = 0;

type CloudDestination = Extract<VoiceTranscriptionDestination, { kind: "cloud" }>;
/** OpenRouter has no default model, so a cloud choice without one is no choice at all. */
function cloudVoiceDestination(
  environmentId: EnvironmentId,
  provider: CloudSpeechProvider,
  model?: CloudSpeechModelId,
): CloudDestination | null {
  if (provider === "openrouter")
    return model ? { kind: "cloud", environmentId, provider, model } : null;
  return { kind: "cloud", environmentId, provider };
}

export function chooseVoiceDestination(
  environmentId: EnvironmentId | null,
  provider?: CloudSpeechProvider,
  model?: CloudSpeechModelId,
) {
  choiceRevision++;
  // A failed change must not leave the old destination armed in this session.
  appAtomRegistry.set(choice, null);
  const destination: VoiceTranscriptionDestination | null =
    environmentId === null
      ? null
      : provider
        ? cloudVoiceDestination(environmentId, provider, model)
        : { kind: "environment", environmentId };
  const grant: VoiceGrant | null = destination && { id: uuidv4(), destination };
  writeVoiceGrant(grant);
  appAtomRegistry.set(choice, grant);
}

export function pendingCloudVoiceChoice(
  id: EnvironmentId,
  provider: CloudSpeechProvider,
  model?: CloudSpeechModelId,
) {
  const revision = ++choiceRevision;
  return () => {
    if (revision === choiceRevision) chooseVoiceDestination(id, provider, model);
  };
}

const native = requireOptionalNativeModule<{
  decodeRecording?: (uri: string) => Promise<Uint8Array>;
}>("T3VoiceTranscription");
export const hasEnvironmentVoiceCapture = typeof native?.decodeRecording === "function";

const voiceConnections = (capability: "voiceTranscription" | "cloudVoiceTranscription") =>
  Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const environment = get(environmentPresentations.presentationAtom(id));
      if (
        !hasEnvironmentVoiceCapture ||
        environment?.connection.phase !== "connected" ||
        !environment.serverConfig?.environment.capabilities[capability] ||
        !sessionHasScope(
          get(environmentSession.sessionStateAtom(id)),
          AuthOrchestrationOperateScope,
        )
      )
        return null;
      return Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(id)));
    }),
  );
export const voiceConnectionAtom = voiceConnections("voiceTranscription");
export const cloudVoiceConnectionAtom = voiceConnections("cloudVoiceTranscription");

// React Native's XMLHttpRequest fetch follows redirects. Expo's native transport honors redirect: "error".
export function runSpeech<A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  signal?: AbortSignal,
  canSend: () => boolean = () => true,
) {
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        effect.pipe(
          Effect.provideService(FetchHttpClient.Fetch, async (url, options) => {
            if (signal?.aborted || !canSend())
              throw new VoiceTranscriptionError({
                code: "cancelled",
                message: m(msg("Your transcription choice changed.")),
              });
            return expoFetch(url, { ...options, redirect: "error" });
          }),
          Effect.provide(context),
        ),
      ),
    ),
    { signal },
  );
}
function environmentTranscriber(
  prepared: PreparedConnection,
  canSend: () => boolean,
  cloud?: CloudDestination,
) {
  const provider = cloud?.provider;
  const model = cloud?.provider === "openrouter" ? cloud.model : undefined;
  return createEnvironmentTranscriber({
    canSend,
    prepare: async (signal) => {
      if (provider) {
        await runSpeech(requireCloudSpeechKey(prepared, provider), signal, canSend);
        return "auto";
      }
      const status = await runSpeech(getEnvironmentSpeechStatus(prepared), signal, canSend);
      if (!status.supported)
        throw new VoiceTranscriptionError({ code: "unavailable", message: status.reason });
      if (status.state === "missing-model")
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: m(
            msg(
              "Install a transcription model for this environment in Settings → Voice, then try again.",
            ),
          ),
        });
      return status.languages
        ? effectiveSpeechLanguage(
            {
              languages: status.languages,
              supportsLanguageDetection: status.supportsLanguageDetection ?? false,
            },
            "auto",
          )
        : "auto";
    },
    decode: (uri) => {
      if (!native?.decodeRecording)
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: m(msg("Update T3 Code to transcribe on an environment.")),
        });
      return native.decodeRecording(uri);
    },
    upload: async (pcm, signal) =>
      (
        await runSpeech(
          provider
            ? transcribeCloudPcm(
                prepared,
                provider,
                pcm,
                DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
                canSend,
                model,
              )
            : transcribeEnvironmentPcm(
                prepared,
                pcm,
                DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
                canSend,
              ),
          signal,
          canSend,
        )
      ).text,
  });
}

const speechAtom = <A, E>(
  id: EnvironmentId,
  read: (prepared: PreparedConnection) => Effect.Effect<A, E, HttpClient.HttpClient>,
  connectionAtom = voiceConnectionAtom,
) =>
  Atom.make((get) => {
    const prepared = get(connectionAtom(id));
    return prepared
      ? Effect.tryPromise({
          try: (signal) => runSpeech(read(prepared), signal),
          catch: (cause) =>
            new VoiceTranscriptionError({
              code: "unavailable",
              message: cause instanceof Error ? cause.message : String(cause),
            }),
        })
      : Effect.succeed(null);
  });

export const voiceSpeechStatusAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, getEnvironmentSpeechStatus),
);
export const cloudVoiceKeysAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, getCloudSpeechKeys, cloudVoiceConnectionAtom),
);
export const cloudVoiceModelsAtom = Atom.family((id: EnvironmentId | null) =>
  id === null
    ? Atom.make(Effect.succeed(null))
    : speechAtom(id, getCloudSpeechModels, cloudVoiceConnectionAtom),
);
export const voiceSpeechModelsAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, (prepared) => getEnvironmentSpeechModels(prepared)),
);
// Fetched once for the model sheet; download progress polls the lighter list above.
export const voiceSpeechBenchmarksAtom = Atom.family((id: EnvironmentId) =>
  speechAtom(id, (prepared) => getEnvironmentSpeechModels(prepared, true)),
);

// null selects on-device; a grant with no usable transcriber must never fall back.
export const voiceRouteAtom = Atom.make((get) => {
  const grant = get(voiceGrantAtom);
  if (!grant) return null;
  const cloud = grant.destination.kind === "cloud" ? grant.destination : undefined;
  const connectionAtom = (cloud ? cloudVoiceConnectionAtom : voiceConnectionAtom)(
    grant.destination.environmentId,
  );
  const connection = get(connectionAtom);
  const registry = get.registry;
  return {
    transcriber:
      connection &&
      environmentTranscriber(
        connection,
        () => registry.get(voiceGrantAtom) === grant && registry.get(connectionAtom) === connection,
        cloud,
      ),
  };
});

export type VoiceDispatchDestination =
  | { readonly kind: "active_thread" }
  | {
      readonly kind: "bot";
      readonly environmentId: EnvironmentId;
      readonly botId: BotId;
      readonly botName: string;
      readonly mainThreadId: ThreadId | null;
    }
  | {
      readonly kind: "swarm";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly swarmTitle: string;
      readonly channel?: string;
    };

export const DEFAULT_VOICE_DISPATCH_DESTINATION: VoiceDispatchDestination = {
  kind: "active_thread",
};

export const voiceDispatchDestinationAtom = Atom.make<VoiceDispatchDestination>(
  DEFAULT_VOICE_DISPATCH_DESTINATION,
).pipe(Atom.keepAlive, Atom.withLabel("mobile:voice-input:dispatch-destination"));

export function selectVoiceDispatchDestination(destination: VoiceDispatchDestination): void {
  appAtomRegistry.set(voiceDispatchDestinationAtom, destination);
}

export function resetVoiceDispatchDestination(): void {
  appAtomRegistry.set(voiceDispatchDestinationAtom, DEFAULT_VOICE_DISPATCH_DESTINATION);
}

export function formatVoiceDispatchDestinationLabel(
  destination: VoiceDispatchDestination,
  activeThreadLabel: string,
): string {
  switch (destination.kind) {
    case "active_thread":
      return activeThreadLabel;
    case "bot":
      return `@${destination.botName}`;
    case "swarm":
      return destination.swarmTitle.trim().length > 0
        ? destination.swarmTitle
        : m(msg({ context: "fallback label for an untitled swarm" })`Swarm`);
  }
}

/** Extracts the newly inserted transcript when a composer commit is redirected to a Bot or Swarm. */
export function extractInsertedTranscript(previousText: string, committedText: string): string {
  if (previousText.length === 0) return committedText.trim();
  if (committedText === previousText) return "";

  let prefix = 0;
  while (
    prefix < previousText.length &&
    prefix < committedText.length &&
    previousText[prefix] === committedText[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < previousText.length - prefix &&
    suffix < committedText.length - prefix &&
    previousText[previousText.length - 1 - suffix] ===
      committedText[committedText.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return committedText.slice(prefix, committedText.length - suffix).trim();
}

export interface VoiceDispatchDependencies {
  readonly ensureBotMainThread: (
    environmentId: EnvironmentId,
    botId: BotId,
  ) => Promise<ThreadId | null>;
  readonly sendBotTurn: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly text: string;
  }) => Promise<boolean>;
  readonly postToSwarm: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly text: string;
    readonly channel?: string;
  }) => Promise<boolean>;
}

export type VoiceDispatchResult =
  | {
      readonly dispatched: false;
      readonly reason: "active_thread" | "empty" | "missing_thread" | "failed";
    }
  | {
      readonly dispatched: true;
      readonly target: "bot" | "swarm";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    };

async function createDefaultVoiceDispatchDependencies(): Promise<VoiceDispatchDependencies> {
  const [
    { runAtomCommand },
    { swarmBotEnvironment },
    { threadEnvironment },
    { agySwarmEnvironment },
  ] = await Promise.all([
    import("@t3tools/client-runtime/state/runtime"),
    import("../../state/swarmBot"),
    import("../../state/threads"),
    import("../../state/agySwarm"),
  ]);

  return {
    ensureBotMainThread: async (environmentId, botId) => {
      const result = await runAtomCommand(appAtomRegistry, swarmBotEnvironment.ensureMainThread, {
        environmentId,
        input: { botId },
      });
      return result._tag === "Success" ? result.value.threadId : null;
    },
    sendBotTurn: async ({ environmentId, threadId, text }) => {
      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
        environmentId,
        input: {
          threadId,
          message: {
            messageId: MessageId.make(uuidv4()),
            role: "user",
            text,
            attachments: [],
          },
          runtimeMode: DEFAULT_RUNTIME_MODE,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          dispatchMode: "queue",
          createdAt: new Date().toISOString(),
        },
      });
      return result._tag === "Success";
    },
    postToSwarm: async ({ environmentId, threadId, text, channel }) => {
      const result = await runAtomCommand(appAtomRegistry, agySwarmEnvironment.post, {
        environmentId,
        input: {
          threadId,
          text,
          ...(channel ? { channel } : {}),
        },
      });
      return result._tag === "Success";
    },
  };
}

export function parseActiveSwarmKey(
  key: string,
  knownEnvironmentIds: ReadonlyArray<EnvironmentId>,
): { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null {
  let matchedEnvId: EnvironmentId | null = null;
  for (const environmentId of knownEnvironmentIds) {
    const prefix = `${environmentId}:`;
    if (
      key.startsWith(prefix) &&
      (matchedEnvId === null || environmentId.length > matchedEnvId.length)
    ) {
      matchedEnvId = environmentId;
    }
  }
  if (matchedEnvId === null) return null;
  const rawThreadId = key.slice(matchedEnvId.length + 1);
  if (rawThreadId.length === 0) return null;
  return {
    environmentId: matchedEnvId,
    threadId: ThreadId.make(rawThreadId),
  };
}

/** Dispatches a completed voice transcript directly to a Bot's main thread or an active Swarm board. */
export async function dispatchVoiceTranscript(input: {
  readonly destination: VoiceDispatchDestination;
  readonly text: string;
  readonly deps?: VoiceDispatchDependencies;
}): Promise<VoiceDispatchResult> {
  if (input.destination.kind === "active_thread") {
    return { dispatched: false, reason: "active_thread" };
  }
  const trimmed = input.text.trim();
  if (trimmed.length === 0) {
    return { dispatched: false, reason: "empty" };
  }

  const deps = input.deps ?? (await createDefaultVoiceDispatchDependencies());

  if (input.destination.kind === "bot") {
    const threadId =
      input.destination.mainThreadId ??
      (await deps.ensureBotMainThread(input.destination.environmentId, input.destination.botId));
    if (threadId === null) {
      return { dispatched: false, reason: "missing_thread" };
    }
    const ok = await deps.sendBotTurn({
      environmentId: input.destination.environmentId,
      threadId,
      text: trimmed,
    });
    return ok
      ? {
          dispatched: true,
          target: "bot",
          environmentId: input.destination.environmentId,
          threadId,
        }
      : { dispatched: false, reason: "failed" };
  }

  const ok = await deps.postToSwarm({
    environmentId: input.destination.environmentId,
    threadId: input.destination.threadId,
    text: trimmed,
    ...(input.destination.channel ? { channel: input.destination.channel } : {}),
  });
  return ok
    ? {
        dispatched: true,
        target: "swarm",
        environmentId: input.destination.environmentId,
        threadId: input.destination.threadId,
      }
    : { dispatched: false, reason: "failed" };
}
