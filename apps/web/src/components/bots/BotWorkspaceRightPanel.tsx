import type {
  BotConnectedAppConfigureInput,
  BotHandoff,
  BotInboxItem,
  BotMemoryFile,
  BotPlaybook,
  BotSummary,
  BrowserProfile,
  ModelSelection,
  PreviewAutomationWorkflowStep,
  ProjectId,
  RuntimeMode,
  ScheduledTask,
  ScheduledTaskUpsertSchedule,
  ThreadId,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { Blocks, BookOpen, Brain, Clock3, Globe2, MessagesSquare } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { cn } from "~/lib/utils";
import { Badge } from "~/components/ui/badge";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useConfigureBotConnectedApp } from "~/state/bots";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotBrowserTab } from "./BotBrowserTab";
import { BotEcosystemTab, type BotEcosystemTabProps } from "./BotEcosystemTab";
import { BotMemoryTab } from "./BotMemoryTab";
import { BotPlaybooksTab } from "./BotPlaybooksTab";
import { BotSchedulesTab } from "./BotSchedulesTab";
import { BotThreadsTab, type BotActivityThreadContext } from "./BotThreadsTab";

export type BotWorkspaceTabId =
  | "threads"
  | "memory"
  | "browser"
  | "playbooks"
  | "schedules"
  | "ecosystem";

export type BotWorkspaceActionResult = void | Promise<void>;

export interface BotManagedThread {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectId?: ProjectId | null;
  readonly projectTitle?: string | undefined;
  readonly status: string;
  readonly pendingApprovals: number;
  readonly pendingQuestions: number;
  readonly updatedAt: string;
}

export interface BotWorkspaceProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly environmentLabel?: string | null;
  readonly path?: string | null;
}

export type BotShowMeRecordingState =
  | {
      readonly status: "idle";
    }
  | {
      readonly status: "recording";
      readonly startedAt?: string | null;
      readonly stepCount?: number;
    }
  | {
      readonly status: "review";
      readonly steps: readonly PreviewAutomationWorkflowStep[];
      readonly markdown: string;
      readonly startedAt?: string | null;
      readonly stoppedAt?: string | null;
    };

export interface BotMemoryFileSaveInput {
  readonly relativePath: string;
  readonly content: string;
  readonly expectedSha256: string | null;
}

export interface BotPlaybookDraftInput {
  readonly slug: string;
  readonly title: string;
  readonly description?: string | null;
  readonly content: string;
  readonly expectedSha256?: string | null;
}

export interface BotScheduleCreateInput {
  readonly title: string;
  readonly prompt: string;
  readonly projectId: ProjectId;
  readonly schedule: ScheduledTaskUpsertSchedule;
  readonly playbook?: {
    readonly id: BotPlaybook["id"];
    readonly slug: BotPlaybook["slug"];
    readonly title: BotPlaybook["title"];
  };
}

export interface BotPreferredModelOption {
  readonly id: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

export type BotConnectedAppStatus = "connected" | "available" | "needs_config";
export type BotConnectedAppScope = "read" | "write";

export interface BotConnectedAppSetupEnvVar {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly secret: boolean;
}

export interface BotConnectedAppSetupRecipeView {
  readonly summary: string;
  readonly steps: readonly string[];
  readonly envVars: readonly BotConnectedAppSetupEnvVar[];
  readonly settingsPath?: string;
  readonly mcpServer?: {
    readonly name: string;
    readonly transport: string;
    readonly url: string;
    readonly headers: readonly {
      readonly name: string;
      readonly valueFromEnvVar: string;
    }[];
  };
  readonly docsUrl?: string;
}

export interface BotConnectedAppItem {
  readonly id: string;
  readonly name: string;
  readonly category?: string;
  readonly description: string;
  readonly icon?: string;
  readonly authKind?: "composio" | "mcp" | "builtin" | string;
  readonly status: BotConnectedAppStatus;
  readonly scope: BotConnectedAppScope;
  readonly setup?: BotConnectedAppSetupRecipeView;
}

export interface BotWorkspaceRightPanelProps {
  readonly bot: BotSummary;
  readonly projects: readonly BotWorkspaceProject[];
  readonly managedThreads: readonly BotManagedThread[];
  readonly handoffs: readonly BotHandoff[];
  readonly activityItems?: readonly BotInboxItem[] | undefined;
  readonly activityThreadContextByThreadId?:
    | ((threadId: ThreadId) => BotActivityThreadContext | undefined)
    | undefined;
  readonly activityDisabled?: boolean | undefined;
  readonly activityRespondingItemIds?: ReadonlySet<string> | undefined;
  readonly onDismissActivityItem?: ((item: BotInboxItem) => void) | undefined;
  readonly memoryFiles: readonly BotMemoryFile[];
  readonly playbooks: readonly BotPlaybook[];
  readonly schedules: readonly ScheduledTask[];
  readonly browserProfiles: readonly BrowserProfile[];
  readonly connectedApps: readonly BotConnectedAppItem[];
  readonly recording: BotShowMeRecordingState;
  readonly modelOptions?: readonly BotPreferredModelOption[] | undefined;
  readonly loading?: boolean | undefined;
  readonly memorySaveError?: string | null | undefined;
  readonly className?: string | undefined;
  readonly activeTab?: BotWorkspaceTabId | undefined;
  readonly defaultActiveTab?: BotWorkspaceTabId | undefined;
  readonly onActiveTabChange?: ((tab: BotWorkspaceTabId) => void) | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onLaunchThread: (projectId: ProjectId, message: string) => BotWorkspaceActionResult;
  readonly onOpenHandoff?: (handoff: BotHandoff) => void;
  readonly onOpenIntegrationsSettings?: (() => void) | undefined;
  readonly onSaveMemoryFile?: (input: BotMemoryFileSaveInput) => BotWorkspaceActionResult;
  readonly onSyncIdentityFromDisk?: () => BotWorkspaceActionResult;
  readonly onSelectBrowserProfile?: (profileId: BrowserProfile["id"]) => BotWorkspaceActionResult;
  readonly onCreateDedicatedBrowserProfile?: () => BotWorkspaceActionResult;
  readonly onOpenBrowserTab?: (profileId: BrowserProfile["id"]) => void;
  readonly onOpenEphemeralBrowserTab?: () => void;
  readonly onStartShowMeRecording?: () => BotWorkspaceActionResult;
  readonly onStopShowMeRecording?: () => BotWorkspaceActionResult;
  readonly onSavePlaybook?: (input: BotPlaybookDraftInput) => BotWorkspaceActionResult;
  readonly onRunPlaybook?: (playbook: BotPlaybook) => void;
  readonly onSchedulePlaybook?: (playbook: BotPlaybook) => void;
  readonly onCreateSchedule?: (input: BotScheduleCreateInput) => BotWorkspaceActionResult;
  readonly onToggleSchedule?: (
    id: ScheduledTask["id"],
    enabled: boolean,
  ) => BotWorkspaceActionResult;
  readonly onRunSchedule?: (id: ScheduledTask["id"]) => BotWorkspaceActionResult;
  readonly onDeleteSchedule?: (id: ScheduledTask["id"]) => BotWorkspaceActionResult;
  readonly onToggleProject?: (projectId: ProjectId, assigned: boolean) => BotWorkspaceActionResult;
  readonly onUpdatePreferredModel?: (selection: ModelSelection | null) => BotWorkspaceActionResult;
  /** The model and effort picker the Apps & Ecosystem tab shows for the bot's own model. */
  readonly preferredModelPicker?: ReactNode | undefined;
  readonly onUpdateRuntimeMode?: (mode: RuntimeMode) => BotWorkspaceActionResult;
  readonly onAddSkill?: (name: string) => BotWorkspaceActionResult;
  readonly onRemoveSkill?: (name: string) => BotWorkspaceActionResult;
  readonly onSetConnectedAppGranted?: (appId: string, granted: boolean) => BotWorkspaceActionResult;
  readonly onConfigureApp?: (input: BotConnectedAppConfigureInput) => BotWorkspaceActionResult;
}

const WORKSPACE_TABS = [
  { id: "threads", label: msg("Threads & Activity"), icon: MessagesSquare },
  { id: "memory", label: msg("Memory"), icon: Brain },
  { id: "browser", label: msg("Browser & Show Me"), icon: Globe2 },
  { id: "playbooks", label: msg("Playbooks"), icon: BookOpen },
  { id: "schedules", label: msg("Schedules"), icon: Clock3 },
  { id: "ecosystem", label: msg("Apps & Ecosystem"), icon: Blocks },
] as const;

const ACTIVITY_LABELS: Record<BotSummary["activity"], string> = {
  idle: msg("Idle", { $context: "bot activity status" }),
  working: msg("Working", { $context: "bot activity status" }),
  needs_approval: msg("Needs approval", { $context: "bot activity status" }),
  needs_input: msg("Needs input", { $context: "bot activity status" }),
  error: msg("Error", { $context: "bot activity status" }),
};

function activityVariant(activity: BotSummary["activity"]) {
  if (activity === "working") return "info" as const;
  if (activity === "needs_approval" || activity === "needs_input") return "warning" as const;
  if (activity === "error") return "error" as const;
  return "outline" as const;
}

function recordingCount(recording: BotShowMeRecordingState): number {
  if (recording.status === "recording") return recording.stepCount ?? 1;
  if (recording.status === "review") return recording.steps.length;
  return 0;
}

function BotEcosystemTabWithConfigure(props: Omit<BotEcosystemTabProps, "onConfigureApp">) {
  const configureConnectedApp = useConfigureBotConnectedApp();
  const onConfigureApp = async (input: BotConnectedAppConfigureInput) => {
    const result = await configureConnectedApp(input);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    throw squashAtomCommandFailure(result);
  };
  return <BotEcosystemTab {...props} onConfigureApp={onConfigureApp} />;
}

export function BotWorkspaceRightPanel(props: BotWorkspaceRightPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const [uncontrolledTab, setUncontrolledTab] = useState<BotWorkspaceTabId>(
    props.defaultActiveTab ?? "threads",
  );
  const [schedulePrefill, setSchedulePrefill] = useState<BotPlaybook | null>(null);
  const activeTab = props.activeTab ?? uncontrolledTab;
  const activityItems = props.activityItems ?? [];

  const selectTab = (tab: BotWorkspaceTabId) => {
    if (props.activeTab === undefined) setUncontrolledTab(tab);
    props.onActiveTabChange?.(tab);
  };

  const schedulePlaybook = (playbook: BotPlaybook) => {
    setSchedulePrefill(playbook);
    selectTab("schedules");
    props.onSchedulePlaybook?.(playbook);
  };

  const counts: Record<BotWorkspaceTabId, number> = {
    threads: props.managedThreads.length + activityItems.length,
    memory: props.memoryFiles.filter((file) => file.kind !== "playbook").length,
    browser: recordingCount(props.recording),
    playbooks: props.playbooks.length,
    schedules: props.schedules.length,
    ecosystem: props.bot.assignedProjectIds.length,
  };

  return (
    <section
      aria-label={gt("Bot workspace manager")}
      className={cn("flex h-full min-h-0 flex-col bg-background", props.className)}
    >
      <header className="shrink-0 border-b border-border px-4 py-4 pe-12 sm:px-5 sm:pe-12">
        <div className="flex min-w-0 items-center gap-3">
          <BotAvatarBadge avatar={props.bot.avatar} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="min-w-0 truncate text-base font-semibold text-foreground">
                {props.bot.name}
              </h2>
              <Badge variant={activityVariant(props.bot.activity)} size="sm">
                {messages(ACTIVITY_LABELS[props.bot.activity])}
              </Badge>
            </div>
            <p className="mt-0.5 truncate text-sm text-muted-foreground">
              {props.bot.title ?? `@${props.bot.handle}`}
            </p>
            {props.bot.provenance ? (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {props.bot.provenance.kind === "user"
                  ? gt("Created in the Bots workspace")
                  : gt("Created by {source}", {
                      source:
                        props.bot.provenance.kind === "bot"
                          ? `@${props.bot.provenance.handle}`
                          : props.bot.provenance.threadTitle,
                    })}
              </p>
            ) : null}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav
          aria-label={gt("Bot workspace sections")}
          className="flex shrink-0 flex-wrap gap-1 border-b border-border p-2 sm:w-44 sm:flex-col sm:flex-nowrap sm:border-b-0 sm:border-e sm:p-3"
          role="tablist"
        >
          {WORKSPACE_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = tab.id === activeTab;
            const count = counts[tab.id];
            return (
              <button
                aria-controls={`bot-workspace-panel-${tab.id}`}
                aria-label={messages(tab.label)}
                aria-selected={selected}
                className={cn(
                  "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors sm:w-full",
                  selected
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
                id={`bot-workspace-tab-${tab.id}`}
                key={tab.id}
                onClick={() => selectTab(tab.id)}
                role="tab"
                type="button"
              >
                <Icon className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 leading-snug">{messages(tab.label)}</span>
                {count > 0 ? (
                  <Badge size="sm" variant={selected ? "secondary" : "outline"}>
                    {count}
                  </Badge>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="min-h-0 min-w-0 flex-1">
          <ScrollArea className="h-full">
            <div className="p-4 sm:p-5">
              {activeTab === "threads" ? (
                <div
                  aria-labelledby="bot-workspace-tab-threads"
                  id="bot-workspace-panel-threads"
                  role="tabpanel"
                >
                  <BotThreadsTab
                    activityDisabled={props.activityDisabled}
                    activityRespondingItemIds={props.activityRespondingItemIds}
                    activityItems={activityItems}
                    activityThreadContextByThreadId={props.activityThreadContextByThreadId}
                    handoffs={props.handoffs}
                    loading={props.loading}
                    managedThreads={props.managedThreads}
                    onDismissActivityItem={props.onDismissActivityItem}
                    onLaunchThread={props.onLaunchThread}
                    onOpenHandoff={props.onOpenHandoff}
                    onOpenThread={props.onOpenThread}
                    projects={props.projects}
                  />
                </div>
              ) : null}
              {activeTab === "memory" ? (
                <div
                  aria-labelledby="bot-workspace-tab-memory"
                  id="bot-workspace-panel-memory"
                  role="tabpanel"
                >
                  <BotMemoryTab
                    files={props.memoryFiles}
                    identityDrift={props.bot.identityDrift}
                    loading={props.loading}
                    onSaveFile={props.onSaveMemoryFile}
                    onSyncIdentity={props.onSyncIdentityFromDisk}
                    saveError={props.memorySaveError ?? null}
                  />
                </div>
              ) : null}
              {activeTab === "browser" ? (
                <div
                  aria-labelledby="bot-workspace-tab-browser"
                  id="bot-workspace-panel-browser"
                  role="tabpanel"
                >
                  <BotBrowserTab
                    browserProfileId={props.bot.browserProfileId}
                    loading={props.loading}
                    onCreateDedicatedProfile={props.onCreateDedicatedBrowserProfile}
                    onOpenBrowserTab={props.onOpenBrowserTab}
                    onOpenEphemeralTab={props.onOpenEphemeralBrowserTab}
                    onSavePlaybook={props.onSavePlaybook}
                    onSelectProfile={props.onSelectBrowserProfile}
                    onStartRecording={props.onStartShowMeRecording}
                    onStopRecording={props.onStopShowMeRecording}
                    playbookSlugs={props.playbooks.map((playbook) => playbook.slug)}
                    profiles={props.browserProfiles}
                    recording={props.recording}
                  />
                </div>
              ) : null}
              {activeTab === "playbooks" ? (
                <div
                  aria-labelledby="bot-workspace-tab-playbooks"
                  id="bot-workspace-panel-playbooks"
                  role="tabpanel"
                >
                  <BotPlaybooksTab
                    fileSha256ByPath={
                      new Map(props.memoryFiles.map((file) => [file.relativePath, file.sha256]))
                    }
                    loading={props.loading}
                    onRunPlaybook={props.onRunPlaybook}
                    onSavePlaybook={props.onSavePlaybook}
                    onSchedulePlaybook={schedulePlaybook}
                    playbooks={props.playbooks}
                  />
                </div>
              ) : null}
              {activeTab === "schedules" ? (
                <div
                  aria-labelledby="bot-workspace-tab-schedules"
                  id="bot-workspace-panel-schedules"
                  role="tabpanel"
                >
                  <BotSchedulesTab
                    assignedProjectIds={props.bot.assignedProjectIds}
                    loading={props.loading}
                    onCreateSchedule={props.onCreateSchedule}
                    onDeleteSchedule={props.onDeleteSchedule}
                    onRunSchedule={props.onRunSchedule}
                    onToggleSchedule={props.onToggleSchedule}
                    prefillPlaybook={schedulePrefill}
                    projects={props.projects}
                    schedules={props.schedules}
                  />
                </div>
              ) : null}
              {activeTab === "ecosystem" ? (
                <div
                  aria-labelledby="bot-workspace-tab-ecosystem"
                  id="bot-workspace-panel-ecosystem"
                  role="tabpanel"
                >
                  {props.onConfigureApp === undefined ? (
                    <BotEcosystemTabWithConfigure
                      bot={props.bot}
                      connectedApps={props.connectedApps}
                      loading={props.loading}
                      modelOptions={props.modelOptions ?? []}
                      onAddSkill={props.onAddSkill}
                      onOpenIntegrationsSettings={props.onOpenIntegrationsSettings}
                      onRemoveSkill={props.onRemoveSkill}
                      onSetConnectedAppGranted={props.onSetConnectedAppGranted}
                      onToggleProject={props.onToggleProject}
                      onUpdatePreferredModel={props.onUpdatePreferredModel}
                      preferredModelPicker={props.preferredModelPicker}
                      onUpdateRuntimeMode={props.onUpdateRuntimeMode}
                      projects={props.projects}
                    />
                  ) : (
                    <BotEcosystemTab
                      bot={props.bot}
                      connectedApps={props.connectedApps}
                      loading={props.loading}
                      modelOptions={props.modelOptions ?? []}
                      onAddSkill={props.onAddSkill}
                      onConfigureApp={props.onConfigureApp}
                      onOpenIntegrationsSettings={props.onOpenIntegrationsSettings}
                      onRemoveSkill={props.onRemoveSkill}
                      onSetConnectedAppGranted={props.onSetConnectedAppGranted}
                      onToggleProject={props.onToggleProject}
                      onUpdatePreferredModel={props.onUpdatePreferredModel}
                      preferredModelPicker={props.preferredModelPicker}
                      onUpdateRuntimeMode={props.onUpdateRuntimeMode}
                      projects={props.projects}
                    />
                  )}
                </div>
              ) : null}
            </div>
          </ScrollArea>
        </div>
      </div>
    </section>
  );
}
