import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  OrchestratorMcpFailure,
  type BotId,
  type BotRecord,
  type ToolActivityIcon,
  type ThreadId,
  type PreviewAutomationOperation,
  type PreviewAutomationConsoleLogsResult,
  type PreviewAutomationDownloadsResult,
  type PreviewAutomationNetworkLogsResult,
  type PreviewAutomationOpenInput,
  type PreviewAutomationProfileDeleteResult,
  type PreviewAutomationProfileMutationResult,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationStatus,
  type PreviewAutomationWorkflowResult,
  type PreviewAutomationWorkflowStartResult,
  type PreviewTabId,
} from "@t3tools/contracts";

import {
  parseAttachmentUuid,
  parseAttachmentFileExtension,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../../../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import * as AgyDatabase from "../../../agy/AgyDatabase.ts";
import * as AgyBotProfileService from "../../../agy/bots/AgyBotProfileService.ts";
import * as AgySwarm from "../../../agy/swarm/AgySwarm.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

/** Whether a preview the agent
 * said nothing about surfaces is the user's `browserAutoShowFloatingPreview`
 * preference, which is desktop-local and unreadable from here — filling in
 * `true` would silently override it for every `preview_open`.
 */
function normalizePreviewOpenInput(input: PreviewAutomationOpenInput): PreviewAutomationOpenInput {
  const open = input.open ?? input.show;
  return {
    ...input,
    ...(open === undefined ? {} : { open, show: open }),
    reuseExistingTab: input.reuseExistingTab ?? true,
  };
}

const invoke = Effect.fn("PreviewToolkit.invoke")(function* <A>(
  operation: PreviewAutomationOperation,
  input: unknown,
  timeoutMs?: number,
  tabId?: PreviewTabId,
): Effect.fn.Return<
  { result: A; toolIcon?: ToolActivityIcon },
  import("@t3tools/contracts").PreviewAutomationError,
  McpInvocationContext.McpInvocationContext | PreviewAutomationBroker.PreviewAutomationBroker
> {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  let targetTabId = tabId;
  const result = yield* broker.invoke<A>({
    onTargetTab: (resolvedTabId) => {
      targetTabId = resolvedTabId;
    },
    scope,
    operation,
    input,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(tabId === undefined ? {} : { tabId }),
  });
  if (
    [
      "status",
      "open",
      "navigate",
      "snapshot",
      "back",
      "forward",
      "reload",
      "profileCreate",
      "profileRename",
      "profileDelete",
      "downloads",
      "consoleLogs",
      "networkLogs",
      "workflowStart",
      "workflowStop",
    ].includes(operation)
  )
    return { result };
  const statusTabId =
    (operation !== "evaluate" && typeof result === "object" && result !== null
      ? (result as { tabId?: PreviewTabId }).tabId
      : undefined) ?? targetTabId;
  const page = yield* broker
    .invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      input: {},
      timeoutMs: 500,
      updateCurrentTab: false,
      ...(statusTabId === undefined ? {} : { tabId: statusTabId }),
    })
    .pipe(Effect.orElseSucceed(() => null));
  return {
    result,
    ...(page?.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
      ? { toolIcon: { _tag: "website" as const, pageUrl: page.url } }
      : {}),
  };
});

const invokeTargeted = <A extends object>(
  operation: PreviewAutomationOperation,
  input: {
    readonly tabId?: PreviewTabId | undefined;
    readonly [key: string]: unknown;
  },
  timeoutMs?: number,
) => {
  const { tabId, ...operationInput } = input;
  return invoke<A>(operation, operationInput, timeoutMs, tabId).pipe(
    Effect.map(({ result, toolIcon }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
    })),
  );
};

const invokeDirect = <A extends object>(operation: PreviewAutomationOperation, input: unknown) =>
  invoke<A>(operation, input).pipe(
    Effect.map(({ result, toolIcon }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
    })),
  );

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);

const UploadedRecordingArtifact = Schema.Struct({
  ...PreviewAutomationRecordingArtifact.fields,
  uploadedAttachmentId: Schema.optional(Schema.String),
});
const decodeUploadedRecordingArtifact = Schema.decodeUnknownEffect(UploadedRecordingArtifact);

export const claimPreviewRecording = Effect.fn("PreviewToolkit.claimRecording")(function* (
  threadId: ThreadId,
  response: unknown,
) {
  const artifact = yield* decodeUploadedRecordingArtifact(response).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewAutomationRecordingTransferError({
          threadId,
          cause,
        }),
    ),
  );
  if (!artifact.uploadedAttachmentId) {
    return yield* new PreviewAutomationRecordingDesktopUpdateRequiredError({ threadId });
  }
  const config = yield* ServerConfig.ServerConfig;
  const uuid = parseAttachmentUuid(artifact.uploadedAttachmentId);
  const extension = parseAttachmentFileExtension(artifact.uploadedAttachmentId);
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${uuid}-${extension}`;
  if (!uuid || !extension || !threadSegment || artifact.uploadedAttachmentId !== pendingId) {
    return yield* new PreviewAutomationRecordingTransferError({
      threadId,
    });
  }
  const finalId = `${threadSegment}-${uuid}-${extension}`;
  const currentPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${pendingId}.${extension}`,
  });
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${finalId}.${extension}`,
  });
  if (!currentPath || !finalPath) {
    return yield* new PreviewAutomationRecordingTransferError({ threadId });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const validateFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.filterOrFail(
        (stat) =>
          stat.type === "File" &&
          Number(stat.size) === artifact.sizeBytes &&
          artifact.sizeBytes > 0 &&
          artifact.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        () => new PreviewAutomationRecordingTransferError({ threadId }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* validateFile(currentPath);
    yield* fileSystem.rename(currentPath, finalPath);
  }).pipe(
    Effect.catchIf(
      (cause) =>
        cause._tag !== "PreviewAutomationRecordingTransferError" &&
        cause.reason._tag === "NotFound",
      () => validateFile(finalPath),
    ),
    Effect.mapError((cause) => new PreviewAutomationRecordingTransferError({ threadId, cause })),
  );
  const { uploadedAttachmentId: _uploadedAttachmentId, ...recording } = artifact;
  return { ...recording, id: finalId, path: finalPath };
});

const BROWSER_SUBMIT_TEXT_PATTERN =
  /\b(submit|send|confirm|save|pay|checkout|publish|post|delete|order|purchase|apply|sign in|log in)\b/i;
const BENIGN_CLICK_LOCATOR_PATTERN =
  /^role=(textbox|searchbox|combobox|tab|tabpanel|heading|region|navigation|main|article|document)(?:\[(?:name|exact)=(?:"[^"\\[\]<>]*"|'[^'\\[\]<>]*'|true|false)(?:\s+(?:name|exact)=(?:"[^"\\[\]<>]*"|'[^'\\[\]<>]*'|true|false))*\])?$/i;
const BROWSER_SUBMIT_KEYS = new Set(["enter", "numpadenter", "return", "space", "spacebar"]);
const hashJson = (value: unknown) => Hash.string(JSON.stringify(value));

const isBrowserSubmitAct = (action: string, decoded: Record<string, unknown>): boolean => {
  if (action === "evaluate" || action === "drag") return true;
  if (action === "type") {
    return (
      decoded.submit === true || (typeof decoded.text === "string" && /[\r\n]/.test(decoded.text))
    );
  }
  if (action === "press") {
    if (typeof decoded.key !== "string") return false;
    // Playwright treats raw CR/LF aliases (`\r`, `\n`) as Enter even inside chords.
    if (/[\r\n]/.test(decoded.key)) return true;
    return decoded.key
      .split("+")
      .some((part) => part === " " || BROWSER_SUBMIT_KEYS.has(part.trim().toLowerCase()));
  }
  if (action === "click") {
    const selector = typeof decoded.selector === "string" ? decoded.selector.trim() : "";
    const locator = typeof decoded.locator === "string" ? decoded.locator.trim() : "";
    const ref = typeof decoded.ref === "string" ? decoded.ref.trim() : "";
    const text = typeof decoded.text === "string" ? decoded.text : "";
    const label = typeof decoded.label === "string" ? decoded.label : "";
    const role = typeof decoded.role === "string" ? decoded.role : "";
    const hasCoords = typeof decoded.x === "number" && typeof decoded.y === "number";

    if (/type\s*=\s*["']?submit/i.test(selector) || /submit/i.test(selector)) return true;
    if (/type\s*=\s*["']?submit/i.test(locator) || /submit/i.test(locator)) return true;
    if (BROWSER_SUBMIT_TEXT_PATTERN.test(`${text} ${label} ${locator} ${selector}`)) {
      return true;
    }
    if (role.toLowerCase() === "button" || /^role=button\b/i.test(locator)) {
      return true;
    }
    // Fail-closed for opaque ref clicks (`aria-ref=...`), coordinate clicks, chained/internal
    // Playwright locators (`>>`, `internal:`), and any selector not statically proven benign.
    if (ref.length > 0 || /^aria-ref=/i.test(locator) || hasCoords) {
      return true;
    }
    if (locator.includes(">>") || /\binternal:/i.test(locator)) {
      return true;
    }
    if (selector.length > 0) {
      return true;
    }
    if (locator.length === 0 || !BENIGN_CLICK_LOCATOR_PATTERN.test(locator)) {
      return true;
    }
  }
  return false;
};

const enforceBrowserSubmitApproval = Effect.fn("PreviewToolkit.enforceBrowserSubmitApproval")(
  function* (action: string, decoded: Record<string, unknown>) {
    if (!isBrowserSubmitAct(action, decoded)) return;
    const scopeOpt = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
    const threadId = Option.getOrUndefined(scopeOpt)?.thread?.threadId;
    if (threadId === undefined) return;
    const botService = Option.getOrUndefined(yield* Effect.serviceOption(BotService.BotService));
    const profileService = Option.getOrUndefined(
      yield* Effect.serviceOption(AgyBotProfileService.AgyBotProfileService),
    );
    if (botService === undefined || profileService === undefined) return;
    const policyFailure = () =>
      new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "Could not verify bot browser submission approval policy.",
      });
    const candidateBots: Array<BotRecord> = [];
    const seenBotIds = new Set<string>();
    const addCandidate = (candidate: BotRecord | null) => {
      if (candidate === null || candidate.archivedAt !== null || seenBotIds.has(candidate.id)) {
        return;
      }
      seenBotIds.add(candidate.id);
      candidateBots.push(candidate);
    };

    const directBot = yield* botService.threadOwner(threadId).pipe(Effect.mapError(policyFailure));
    addCandidate(directBot);

    if (directBot === null) {
      const dbOpt = yield* Effect.serviceOption(AgyDatabase.AgyDatabase);
      if (Option.isSome(dbOpt)) {
        const rows = yield* dbOpt.value.sql<{ readonly bot_id: string | null }>`
          SELECT bot_id
          FROM agy_swarm_bot_threads
          WHERE thread_id = ${threadId}
          LIMIT 1
        `.pipe(Effect.mapError(policyFailure));
        const dbBotId = rows[0]?.bot_id;
        if (dbBotId !== null && dbBotId !== undefined && dbBotId.length > 0) {
          const recruitedBot = yield* botService
            .get({ id: dbBotId as BotId })
            .pipe(Effect.mapError(policyFailure));
          addCandidate(recruitedBot);
        }
      }

      const swarmOpt = yield* Effect.serviceOption(AgySwarm.AgySwarm);
      if (Option.isSome(swarmOpt) && swarmOpt.value.memberForThread !== undefined) {
        const member = yield* swarmOpt.value
          .memberForThread(threadId)
          .pipe(Effect.mapError(policyFailure));
        if (member !== null && member.coordinatorThreadId !== null) {
          const coordinatorBot = yield* botService
            .threadOwner(member.coordinatorThreadId)
            .pipe(Effect.mapError(policyFailure));
          addCandidate(coordinatorBot);
        }
      }
    }

    let bot: BotRecord | null = null;
    for (const candidate of candidateBots) {
      const gates = yield* profileService
        .getRequireApprovalFor(candidate.id)
        .pipe(Effect.mapError(policyFailure));
      if (gates.includes("browser_submit")) {
        bot = candidate;
        break;
      }
    }
    if (bot === null) return;

    const state = `${bot.id}:${action}:${hashJson(decoded)}`;
    const reply = yield* McpClientInput.answered("bot-browser-submit");
    const answer =
      reply !== undefined && reply.state === state
        ? reply.answer
        : yield* McpClientInput.askApproval({
            key: "bot-browser-submit",
            state,
            message: `@${bot.handle} requires approval before submitting in the browser (${action}). Approve this action?`,
          });
    if (answer !== "accepted") {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          answer === "declined"
            ? "The user declined this browser submission."
            : `Browser submission requires user approval (${answer}).`,
      });
    }
  },
);

const handlers = {
  preview_dialog: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("dialog", input),
  ),
  preview_status: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("status", input ?? {}),
  ),
  // Models often pass a dev server as both `url` and `target`; the target knows the environment.
  preview_open: McpToolAccess.actsAsCaller(({ target, url, ...input }) =>
    Effect.gen(function* () {
      let profileId = input.profileId;
      if (profileId === undefined && input.ephemeral !== true) {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const threadId = scope.thread?.threadId;
        if (threadId !== undefined) {
          const botService = yield* Effect.serviceOption(BotService.BotService);
          if (Option.isSome(botService)) {
            const owner = yield* botService.value
              .threadOwner(threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (owner !== null && owner.archivedAt === null && owner.browserProfileId !== null) {
              profileId = owner.browserProfileId;
            }
          }
        }
      }
      const openInput = {
        ...input,
        ...(profileId === undefined ? {} : { profileId }),
        ...(target === undefined && url !== undefined ? { url } : {}),
      };
      const opened = yield* invokeTargeted<PreviewAutomationStatus>(
        "open",
        normalizePreviewOpenInput(openInput),
      );
      if (target === undefined || opened.tabId === null) return opened;
      return yield* invokeTargeted<PreviewAutomationStatus>("navigate", {
        target,
        tabId: opened.tabId,
      });
    }),
  ),
  preview_navigate: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("navigate", input, input.timeoutMs),
  ),
  preview_resize: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationResizeResult>("resize", input, input.timeoutMs),
  ),
  preview_set_appearance: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationSetColorSchemeResult>("setColorScheme", input),
  ),
  preview_snapshot: McpToolAccess.readsAsCaller((input) => {
    const { includeImage, save, ...operationInput } = input ?? {};
    // The saved file is for people, so it keeps the resolution the agent's image is capped below.
    return invokeTargeted<PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata>(
      "snapshot",
      {
        ...operationInput,
        ...(save === true ? { fullScreenshot: true } : {}),
        ...(includeImage === true || save === true ? {} : { pixelsRequired: false }),
      },
    );
  }),
  preview_act: McpToolAccess.actsAsCaller(({ action, ...input }) =>
    // The flat schema offers modifiers to every action; decoding would silently drop them.
    (input.modifiers !== undefined && !("modifiers" in PreviewAutomationActInputs[action].fields)
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `${action} does not take modifiers; only press does.`,
          }),
        )
      : decodeActInput[action](input).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
          ),
        )
    ).pipe(
      Effect.flatMap((decoded) =>
        enforceBrowserSubmitApproval(action, decoded as Record<string, unknown>).pipe(
          Effect.andThen(
            invokeTargeted<object>(
              action,
              decoded,
              "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
            ),
          ),
        ),
      ),
    ),
  ),
  preview_evaluate: McpToolAccess.actsAsCaller(({ tabId, ...input }) =>
    enforceBrowserSubmitApproval("evaluate", {
      ...(tabId === undefined ? {} : { tabId }),
      ...input,
    }).pipe(
      Effect.andThen(
        invoke<unknown>("evaluate", input, undefined, tabId).pipe(
          Effect.map(({ result, toolIcon }) => ({
            value: result ?? null,
            ...(toolIcon ? { toolIcon } : {}),
          })),
        ),
      ),
    ),
  ),
  preview_wait_for: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<object>("waitFor", input, input.timeoutMs),
  ),
  preview_history: McpToolAccess.actsAsCaller(({ action, hardReload, ...input }) =>
    invokeTargeted<PreviewAutomationStatus>(
      action,
      {
        ...input,
        ...(action === "reload" && hardReload !== undefined ? { hardReload } : {}),
      },
      input.timeoutMs,
    ),
  ),
  preview_profile_create: McpToolAccess.actsAsCaller((input) =>
    invokeDirect<PreviewAutomationProfileMutationResult>("profileCreate", input),
  ),
  preview_profile_rename: McpToolAccess.actsAsCaller((input) =>
    invokeDirect<PreviewAutomationProfileMutationResult>("profileRename", input),
  ),
  preview_profile_delete: McpToolAccess.actsAsCaller((input) =>
    invokeDirect<PreviewAutomationProfileDeleteResult>("profileDelete", input),
  ),
  preview_downloads: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<PreviewAutomationDownloadsResult>("downloads", input ?? {}),
  ),
  preview_console_logs: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<PreviewAutomationConsoleLogsResult>("consoleLogs", input ?? {}),
  ),
  preview_network_logs: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<PreviewAutomationNetworkLogsResult>("networkLogs", input ?? {}),
  ),
  preview_workflow_start: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationWorkflowStartResult>("workflowStart", input ?? {}),
  ),
  preview_workflow_stop: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationWorkflowResult>("workflowStop", input ?? {}),
  ),
  preview_recording_start: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationRecordingStatus>("recordingStart", input ?? {}).pipe(
      Effect.map((status) => ({ ...status, maxSizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES })),
    ),
  ),
  preview_recording_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const { tabId, ...operationInput } = input;
      const response = yield* invoke<unknown>(
        "recordingStop",
        { ...operationInput, transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
        tabId,
      );
      const artifact = yield* claimPreviewRecording(scope.thread.threadId, response.result);
      return { ...artifact, ...(response.toolIcon ? { toolIcon: response.toolIcon } : {}) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PreviewToolkit.tools>;

const { preview_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(PreviewStandardToolkit, standardHandlers);

export const layerSnapshot = McpToolAccess.toLayer(PreviewSnapshotToolkit, {
  preview_snapshot,
});
