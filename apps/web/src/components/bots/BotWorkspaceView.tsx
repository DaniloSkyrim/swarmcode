import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  type BotEnsureMainThreadResult,
  type BotInboxItem,
  type BotPlaybook,
  type BotRecord,
  type BrowserProfile,
  type ProjectId,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import { ArrowRightLeft, MoreHorizontal, Pencil, SlidersHorizontal, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import ChatView from "~/components/ChatView";
import { BackgroundThreadContext } from "~/components/chat/backgroundThread";
import { useOpenThreadFamily } from "~/components/ThreadRouteView";
import { ComposerHandleContext } from "~/composerHandleContext";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { usePreviewSession } from "~/components/preview/usePreviewSession";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { SidebarInset } from "~/components/ui/sidebar";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { useClientSettings } from "~/hooks/useSettings";
import { newMessageId } from "~/lib/utils";
import { useThreadPreviewState } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  useProjects,
  useQuietThreadShell,
  useQuietThreadShells,
  useServerConfigs,
} from "~/state/entities";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { serverEnvironment } from "~/state/server";
import { threadEnvironment, useEnvironmentThread } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import {
  botConnectedAppsCatalogAtom,
  botHandoffsAtom,
  botInboxAtom,
  botManagedThreadsAtom,
  botMemoryAtom,
  botPlaybooksAtom,
  botsListAtom,
  useBotsSupported,
  useCreateBotHandoff,
  useCreateBrowserProfileForBot,
  useDeleteBotScheduledTask,
  useDismissBotInbox,
  useEnsureBotMainThread,
  useLaunchBotThread,
  useRespondToBotInbox,
  useRunBotScheduledTaskNow,
  useSaveBotPlaybook,
  useStartBotWorkflow,
  useStopBotWorkflow,
  useToggleBotScheduledTask,
  useUpdateBot,
  useUpsertBotScheduledTask,
  useWriteBotMemoryFile,
} from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { deriveProviderEntriesByEnvironment } from "~/providerInstances";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotStatusDot } from "./BotStatusDot";
import { withEffectiveBotActivity } from "./botActivity";
import { BotPreferredModelPicker } from "./BotModelPicker";
import { BotEditorDialog } from "./BotEditorDialog";
import {
  BotHandoffDialog,
  botHandoffTargetBots,
  type BotHandoffSubmitInput,
} from "./BotHandoffDialog";
import { BotInboxStrip, type BotInboxResolutionInput } from "./BotInboxStrip";
import {
  BotWorkspaceRightPanel,
  type BotManagedThread,
  type BotScheduleCreateInput,
  type BotShowMeRecordingState,
} from "./BotWorkspaceRightPanel";
import {
  botPreferredModelOptions,
  botSchedulesForBot,
  botScheduleUpsertInput,
  botWorkflowRecordingStarted,
  botWorkflowRecordingStopped,
  respondToBotInboxItem,
  runBotPlaybookNow,
  unwrapBotCommandResult,
} from "./BotWorkspaceView.logic";

function queryData<A>(result: { data: unknown }, fallback: A): A {
  return (result.data as A | undefined) ?? fallback;
}

async function commandPromise<A, E>(result: Promise<AtomCommandResult<A, E>>): Promise<void> {
  await unwrapBotCommandResult(result);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function BotPreviewSessionSync({
  threadRef,
}: {
  threadRef: Parameters<typeof usePreviewSession>[0];
}) {
  usePreviewSession(threadRef);
  return null;
}

export function BotWorkspaceView({ botId }: { botId: BotRecord["id"] }) {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const supported = useBotsSupported();
  const threadShells = useQuietThreadShells();
  // Statuses follow the bots' live threads, so a finished run reads as idle at once.
  const liveBots = useAtomValue(botsListAtom);
  const bots = withEffectiveBotActivity(liveBots, threadShells);
  const bot = bots.find((candidate) => candidate.id === botId) ?? null;
  // The stored record, whose identity does not follow thread status ticks.
  const storedBot = liveBots.find((candidate) => candidate.id === botId) ?? null;
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const providersByEnvironment = useEnvironmentProviders();
  const browserProfiles = useClientSettings((settings) =>
    resolveBrowserProfiles(settings.browserProfiles),
  );
  const ensureMainThread = useEnsureBotMainThread();
  const updateBot = useUpdateBot();
  const respondToInbox = useRespondToBotInbox();
  const dismissInbox = useDismissBotInbox();
  const launchThread = useLaunchBotThread();
  const createHandoff = useCreateBotHandoff();
  const writeMemoryFile = useWriteBotMemoryFile();
  const savePlaybook = useSaveBotPlaybook();
  const startWorkflow = useStartBotWorkflow();
  const stopWorkflow = useStopBotWorkflow();
  const upsertScheduledTask = useUpsertBotScheduledTask();
  const toggleScheduledTask = useToggleBotScheduledTask();
  const runScheduledTaskNow = useRunBotScheduledTaskNow();
  const deleteScheduledTask = useDeleteBotScheduledTask();
  const createBrowserProfile = useCreateBrowserProfileForBot();
  const openPreview = useAtomCommand(previewEnvironment.open);
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const [editorOpen, setEditorOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffInitialTargetId, setHandoffInitialTargetId] = useState<BotRecord["id"] | null>(
    null,
  );
  const [handoffDialogVersion, setHandoffDialogVersion] = useState(0);
  const [manageOpen, setManageOpen] = useState(false);
  const [recording, setRecording] = useState<BotShowMeRecordingState>({ status: "idle" });
  const [respondingIds, setRespondingIds] = useState<ReadonlySet<string>>(new Set());
  const [ensuredMainThread, setEnsuredMainThread] = useState<{
    readonly botId: BotRecord["id"];
    readonly threadId: ThreadId;
  } | null>(null);
  const ensuringRef = useRef<string | null>(null);
  const recordingTabIdRef = useRef<string | null>(null);

  const ensuredMainThreadId =
    ensuredMainThread?.botId === botId ? ensuredMainThread.threadId : null;
  const mainThreadId = bot?.mainThreadId ?? ensuredMainThreadId;
  const mainThreadRef =
    environmentId !== null && mainThreadId !== null && mainThreadId !== undefined
      ? scopeThreadRef(environmentId, mainThreadId)
      : null;
  const mainThreadShell = useQuietThreadShell(mainThreadRef);
  const mainThreadDetail = useEnvironmentThread(
    mainThreadRef !== null && mainThreadShell === null ? mainThreadRef.environmentId : null,
    mainThreadRef !== null && mainThreadShell === null ? mainThreadRef.threadId : null,
  );
  useOpenThreadFamily(mainThreadRef, mainThreadRef !== null && mainThreadShell === null);
  const mainThreadHydrated = mainThreadShell !== null || Option.isSome(mainThreadDetail.data);
  const previewState = useThreadPreviewState(mainThreadRef);

  const inboxQuery = useEnvironmentQuery(botInboxAtom(botId));
  const memoryQuery = useEnvironmentQuery(botMemoryAtom(botId));
  const playbooksQuery = useEnvironmentQuery(botPlaybooksAtom(botId));
  const handoffsQuery = useEnvironmentQuery(botHandoffsAtom(botId));
  const managedThreadsQuery = useEnvironmentQuery(botManagedThreadsAtom(botId));
  const connectedAppsQuery = useEnvironmentQuery(botConnectedAppsCatalogAtom);
  const scheduledTasksQuery = useEnvironmentQuery(
    environmentId !== null && supported
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  const inboxItems = queryData(inboxQuery, { items: [] as readonly BotInboxItem[] }).items;
  const pendingInboxItems = inboxItems.filter((item) => item.status === "pending");
  const actionableInboxItems = pendingInboxItems.filter(
    (item) => item.kind === "permission_approval" || item.kind === "user_question",
  );
  const activityInboxItems = pendingInboxItems
    .filter((item) => item.kind !== "permission_approval" && item.kind !== "user_question")
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const manageAttentionCount = actionableInboxItems.length + activityInboxItems.length;
  const memoryFiles = queryData(memoryQuery, {
    files: [],
    identityDrift: false,
  }).files;
  const playbooks = queryData(playbooksQuery, {
    playbooks: [] as readonly BotPlaybook[],
  }).playbooks;
  const handoffs = queryData(handoffsQuery, { handoffs: [] }).handoffs;
  const managedThreadIds = queryData(managedThreadsQuery, {
    threadIds: [] as readonly ThreadId[],
  }).threadIds;
  const connectedApps = queryData(connectedAppsQuery, { apps: [] })
    .apps as never as readonly import("./BotWorkspaceRightPanel").BotConnectedAppItem[];
  const scheduledTasks = queryData(scheduledTasksQuery, {
    tasks: [] as readonly ScheduledTask[],
  }).tasks;
  const providerEntriesByEnvironment = deriveProviderEntriesByEnvironment(
    [...serverConfigs].map(
      ([configEnvironmentId, config]) =>
        [
          configEnvironmentId,
          providersByEnvironment.get(configEnvironmentId) ?? [],
          config.settings,
        ] as const,
    ),
  );
  const providerEntries = [
    ...(providerEntriesByEnvironment.get(environmentId ?? "")?.values() ?? []),
  ];
  const preferredModelOptions = botPreferredModelOptions(providerEntries);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server to allocate the bot main thread once while this workspace is mounted
  useEffect(() => {
    if (!supported || storedBot === null || mainThreadId !== null) return;
    if (ensuringRef.current === storedBot.id) return;
    ensuringRef.current = storedBot.id;
    void ensureMainThread({ botId: storedBot.id })
      .then((result) => {
        if (result._tag === "Success") {
          const value = result.value as BotEnsureMainThreadResult;
          setEnsuredMainThread({ botId: storedBot.id, threadId: value.threadId });
        } else if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt("Could not prepare the bot main thread"),
            description: errorMessage(error),
          });
        }
      })
      .finally(() => {
        if (ensuringRef.current === storedBot.id) ensuringRef.current = null;
      });
  }, [storedBot, ensureMainThread, gt, mainThreadId, supported]);

  if (!supported) {
    return (
      <SidebarInset className="flex h-svh items-center justify-center">
        <p className="text-sm text-muted-foreground">
          <T>This server does not support bots.</T>
        </p>
      </SidebarInset>
    );
  }
  if (bot === null) {
    return (
      <SidebarInset className="flex h-svh items-center justify-center">
        <p className="text-sm text-muted-foreground">
          <T>Bot not found.</T>
        </p>
      </SidebarInset>
    );
  }

  const workspaceProjects = projects.map((project) => ({
    id: project.id,
    title: project.title,
  }));
  const managedThreads: BotManagedThread[] = managedThreadIds.map((threadId) => {
    const shell = threadShells.find((thread) => thread.id === threadId);
    return {
      threadId,
      title: shell?.title ?? gt("Untitled thread"),
      projectId: shell?.projectId ?? null,
      projectTitle: projects.find((project) => project.id === shell?.projectId)?.title,
      status: shell?.runtime?.status ?? "idle",
      pendingApprovals: shell?.hasPendingApprovals ? 1 : 0,
      pendingQuestions: shell?.hasPendingUserInput ? 1 : 0,
      updatedAt: shell?.updatedAt ?? bot.updatedAt,
    };
  });

  const inboxThreadContextByThreadId = (threadId: ThreadId) => {
    const shell = threadShells.find((thread) => thread.id === threadId);
    if (!shell) return undefined;
    return {
      title: shell.title,
      projectTitle: projects.find((project) => project.id === shell.projectId)?.title,
    };
  };

  const openThread = (threadId: ThreadId) => {
    if (environmentId === null) return;
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };
  const handoffTargets = botHandoffTargetBots(bots, bot.id);
  const openHandoff = (targetBotId: BotRecord["id"] | null = null) => {
    setHandoffInitialTargetId(targetBotId);
    setHandoffDialogVersion((version) => version + 1);
    setHandoffOpen(true);
  };
  const openIntegrationsSettings = () => {
    void navigate({ to: "/settings/browser" });
  };
  const submitHandoff = (input: BotHandoffSubmitInput): Promise<void> => {
    const target = handoffTargets.find((candidate) => candidate.id === input.toBotId);
    if (mainThreadId === null) {
      return Promise.reject(new Error(gt("The bot main thread is not ready.")));
    }
    if (!target) {
      return Promise.reject(new Error(gt("Choose an active target bot for the handoff.")));
    }
    return commandPromise(
      createHandoff({
        fromBotId: bot.id,
        toBotId: input.toBotId,
        sourceThreadId: mainThreadId,
        prompt: input.prompt,
      }),
    ).then(() => {
      handoffsQuery.refresh();
      toastManager.add({
        type: "success",
        title: gt("Handoff sent"),
        description: gt("@{handle} will report back to this bot's inbox.", {
          handle: target.handle,
        }),
      });
    });
  };
  const showActionError = (title: string, error: unknown) => {
    toastManager.add({ type: "error", title, description: errorMessage(error) });
  };
  const updateBotFields = (patch: Record<string, unknown>) =>
    commandPromise(updateBot({ id: bot.id, ...patch })).catch((error: unknown) => {
      showActionError(gt("Could not update bot"), error);
    });

  const archiveBot = () => {
    const confirmation = requestConfirmDialog(
      gt(
        "Archive @{handle}?\nThis bot will stop receiving new work. Its threads and memory stay available.",
        { handle: bot.handle },
      ),
      { variant: "destructive" },
    );
    if (!confirmation) return;
    void confirmation.then((confirmed) => {
      if (!confirmed) return;
      return commandPromise(updateBot({ id: bot.id, archived: true })).then(
        () => navigate({ to: "/" }),
        (error: unknown) => showActionError(gt("Could not archive bot"), error),
      );
    });
  };

  const botSchedules = botSchedulesForBot(scheduledTasks, bot.id);

  const respond = (item: BotInboxItem, response: BotInboxResolutionInput) => {
    setRespondingIds((current) => new Set([...current, item.id]));
    void respondToBotInboxItem({ item, response, respond: respondToInbox, dismiss: dismissInbox })
      .catch((error: unknown) => {
        showActionError(gt("Could not respond to the inbox item"), error);
      })
      .finally(() => {
        setRespondingIds((current) => {
          const next = new Set(current);
          next.delete(item.id);
          return next;
        });
      });
  };

  const openBrowserTab = (profileId: BrowserProfile["id"]) => {
    if (mainThreadRef === null) return;
    void openPreviewSession({ openPreview, threadRef: mainThreadRef, profileId }).then((result) => {
      if (result._tag === "Success") {
        recordingTabIdRef.current = result.value.tabId;
        useRightPanelStore.getState().openBrowser(mainThreadRef, result.value.tabId);
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Unable to open browser"),
          description: errorMessage(squashAtomCommandFailure(result)),
        });
      }
    });
  };

  const startShowMeRecording = async () => {
    if (mainThreadId === null) return;
    const tabId = previewState.activeTabId ?? recordingTabIdRef.current ?? undefined;
    setRecording({ status: "recording" });
    try {
      const result = await unwrapBotCommandResult(
        startWorkflow({
          botId: bot.id,
          threadId: mainThreadId,
          ...(tabId === undefined || tabId.trim().length === 0 ? {} : { tabId }),
        }),
      );
      recordingTabIdRef.current = result.tabId;
      setRecording(botWorkflowRecordingStarted(result));
    } catch (error) {
      setRecording({ status: "idle" });
      toastManager.add({
        type: "error",
        title: gt("Could not start Show Me recording"),
        description: errorMessage(error),
      });
    }
  };

  const stopShowMeRecording = async () => {
    if (mainThreadId === null) return;
    const tabId = previewState.activeTabId ?? recordingTabIdRef.current ?? undefined;
    try {
      const result = await unwrapBotCommandResult(
        stopWorkflow({
          botId: bot.id,
          threadId: mainThreadId,
          ...(tabId === undefined || tabId.trim().length === 0 ? {} : { tabId }),
        }),
      );
      recordingTabIdRef.current = null;
      setRecording(botWorkflowRecordingStopped(result));
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("Could not stop Show Me recording"),
        description: errorMessage(error),
      });
    }
  };

  const runPlaybook = (playbook: (typeof playbooks)[number]) => {
    if (environmentId === null) return;
    void runBotPlaybookNow({
      environmentId,
      bot: { ...bot, mainThreadId },
      playbook,
      messageId: newMessageId(),
      startTurn: startThreadTurn,
      threadRuntimeMode: mainThreadShell?.runtimeMode ?? null,
      threadInteractionMode: mainThreadShell?.interactionMode ?? null,
      threadModelSelection: mainThreadShell?.modelSelection ?? null,
    }).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: gt("Could not run playbook"),
        description: errorMessage(error),
      });
    });
  };

  const createSchedule = (input: BotScheduleCreateInput) => {
    const modelSelection = bot.preferredModelSelection ?? mainThreadShell?.modelSelection ?? null;
    if (modelSelection === null) {
      return Promise.reject(
        new Error(gt("Choose a preferred model before creating a bot schedule.")),
      );
    }
    return commandPromise(
      upsertScheduledTask(
        botScheduleUpsertInput({
          bot,
          title: input.title,
          prompt: input.prompt,
          projectId: input.projectId,
          schedule: input.schedule,
          modelSelection,
        }),
      ),
    );
  };
  const toggleSchedule = (id: ScheduledTask["id"], enabled: boolean) => {
    void commandPromise(toggleScheduledTask({ id, enabled })).catch((error: unknown) => {
      showActionError(gt("Could not update the schedule"), error);
    });
  };
  const runSchedule = (id: ScheduledTask["id"]) => {
    void commandPromise(runScheduledTaskNow({ id })).catch((error: unknown) => {
      showActionError(gt("Could not run the schedule"), error);
    });
  };
  const removeSchedule = (id: ScheduledTask["id"]) => {
    void commandPromise(deleteScheduledTask({ id })).catch((error: unknown) => {
      showActionError(gt("Could not delete the schedule"), error);
    });
  };

  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      {mainThreadRef === null ? null : <BotPreviewSessionSync threadRef={mainThreadRef} />}
      <div className="flex h-full min-h-0">
        <main className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
            <BotAvatarBadge avatar={bot.avatar} size="sm" />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <h1 className="truncate text-sm font-semibold sm:text-base">{bot.name}</h1>
              <span className="hidden min-w-0 truncate text-sm text-muted-foreground sm:inline">
                @{bot.handle}
              </span>
              <BotStatusDot status={bot.activity} />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                aria-expanded={manageOpen}
                aria-haspopup="dialog"
                onClick={() => setManageOpen(true)}
                size="sm"
                variant="outline"
              >
                <SlidersHorizontal />
                <T>Manage</T>
                {manageAttentionCount > 0 ? (
                  <Badge size="sm" variant={actionableInboxItems.length > 0 ? "warning" : "info"}>
                    {manageAttentionCount}
                  </Badge>
                ) : null}
              </Button>
              <Menu>
                <MenuTrigger
                  render={
                    <Button aria-label={gt("Bot actions")} size="icon-sm" variant="ghost">
                      <MoreHorizontal />
                    </Button>
                  }
                />
                <MenuPopup align="end">
                  <MenuItem disabled={handoffTargets.length === 0} onClick={() => openHandoff()}>
                    <ArrowRightLeft />
                    <T>Handoff to another bot…</T>
                  </MenuItem>
                  <MenuItem onClick={() => setEditorOpen(true)}>
                    <Pencil />
                    <T>Edit bot details…</T>
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={archiveBot}>
                    <Trash2 />
                    <T>Archive bot</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
          </header>

          <div className="flex min-h-0 flex-1 flex-col">
            {actionableInboxItems.length > 0 ? (
              <div className="shrink-0 border-b border-border bg-background px-4 py-3">
                <BotInboxStrip
                  items={actionableInboxItems}
                  onOpenThread={(item) => openThread(item.threadId)}
                  onRespond={respond}
                  respondingItemIds={respondingIds}
                  threadContextByThreadId={inboxThreadContextByThreadId}
                />
              </div>
            ) : null}
            {mainThreadRef === null || !mainThreadHydrated ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <div className="w-full max-w-md space-y-3">
                  <Skeleton className="h-8 w-2/3" />
                  <Skeleton className="h-32 w-full" shape="card" />
                  <p className="text-center text-sm text-muted-foreground">
                    <T>Preparing this bot’s main thread…</T>
                  </p>
                </div>
              </div>
            ) : (
              <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col">
                <BackgroundThreadContext value>
                  <ComposerHandleContext value={null}>
                    <ChatView
                      embedded={{
                        hostRef: mainThreadRef,
                        openToolDiff: () => undefined,
                        runShellCommand: () => undefined,
                      }}
                      environmentId={mainThreadRef.environmentId}
                      key={mainThreadRef.threadId}
                      routeKind="server"
                      threadId={mainThreadRef.threadId}
                    />
                  </ComposerHandleContext>
                </BackgroundThreadContext>
              </div>
            )}
          </div>
        </main>

        <Sheet onOpenChange={(open) => setManageOpen(open)} open={manageOpen}>
          <SheetPopup className="max-w-3xl" side="right">
            <SheetHeader className="sr-only">
              <SheetTitle>{gt("Manage {name}", { name: bot.name })}</SheetTitle>
            </SheetHeader>
            <BotWorkspaceRightPanel
              activityItems={activityInboxItems}
              activityRespondingItemIds={respondingIds}
              activityThreadContextByThreadId={inboxThreadContextByThreadId}
              bot={bot}
              browserProfiles={browserProfiles}
              connectedApps={connectedApps}
              handoffs={handoffs}
              loading={managedThreadsQuery.isPending}
              managedThreads={managedThreads}
              memoryFiles={memoryFiles}
              modelOptions={preferredModelOptions}
              onCreateDedicatedBrowserProfile={() =>
                createBrowserProfile(bot.name).then((profile) => {
                  if (profile !== null) return updateBotFields({ browserProfileId: profile.id });
                })
              }
              onLaunchThread={(projectId: ProjectId, message: string) => {
                void commandPromise(launchThread({ botId: bot.id, projectId, message })).catch(
                  (error: unknown) => showActionError(gt("Could not launch bot thread"), error),
                );
              }}
              onCreateSchedule={createSchedule}
              onDismissActivityItem={(item) => respond(item, { status: "dismissed" })}
              onDeleteSchedule={removeSchedule}
              onOpenBrowserTab={openBrowserTab}
              onOpenEphemeralBrowserTab={() => openBrowserTab(INCOGNITO_BROWSER_PROFILE_ID)}
              onOpenIntegrationsSettings={openIntegrationsSettings}
              onOpenThread={openThread}
              onRunPlaybook={runPlaybook}
              onRunSchedule={runSchedule}
              onSaveMemoryFile={(input) =>
                commandPromise(writeMemoryFile({ botId: bot.id, ...input }))
              }
              onSavePlaybook={(input) => commandPromise(savePlaybook({ botId: bot.id, ...input }))}
              onStartShowMeRecording={startShowMeRecording}
              onStopShowMeRecording={stopShowMeRecording}
              onToggleSchedule={toggleSchedule}
              onSelectBrowserProfile={(profileId: BrowserProfile["id"]) =>
                updateBotFields({ browserProfileId: profileId })
              }
              onSetConnectedAppGranted={(appId, granted) =>
                updateBotFields({
                  connectedAppIds: granted
                    ? [...new Set([...bot.connectedAppIds, appId])]
                    : bot.connectedAppIds.filter((id) => id !== appId),
                })
              }
              onToggleProject={(projectId, assigned) =>
                updateBotFields({
                  assignedProjectIds: assigned
                    ? [...new Set([...bot.assignedProjectIds, projectId])]
                    : bot.assignedProjectIds.filter((id) => id !== projectId),
                })
              }
              onUpdatePreferredModel={(selection) =>
                updateBotFields({ preferredModelSelection: selection })
              }
              preferredModelPicker={
                <BotPreferredModelPicker
                  value={bot.preferredModelSelection}
                  onChange={(selection) =>
                    void updateBotFields({ preferredModelSelection: selection })
                  }
                />
              }
              onUpdateRuntimeMode={(mode) => updateBotFields({ defaultRuntimeMode: mode })}
              playbooks={playbooks}
              projects={workspaceProjects}
              recording={recording}
              schedules={botSchedules}
            />
          </SheetPopup>
        </Sheet>
      </div>
      <BotHandoffDialog
        initialTargetBotId={handoffInitialTargetId}
        key={handoffDialogVersion}
        onClose={() => setHandoffOpen(false)}
        onSubmit={submitHandoff}
        open={handoffOpen}
        sourceBot={bot}
        sourceThreadId={mainThreadId}
        targetBots={handoffTargets}
      />
      <BotEditorDialog
        browserProfiles={browserProfiles}
        connectedApps={connectedApps.map((app) => ({
          id: app.id,
          name: app.name,
          description: app.description,
          status: app.status,
        }))}
        initialBot={bot}
        mode="edit"
        onClose={() => setEditorOpen(false)}
        onSubmit={(input) => {
          if (!("id" in input)) return;
          void commandPromise(updateBot(input)).catch((error: unknown) => {
            showActionError(gt("Could not update bot"), error);
          });
        }}
        open={editorOpen}
        projects={workspaceProjects}
      />
    </SidebarInset>
  );
}
