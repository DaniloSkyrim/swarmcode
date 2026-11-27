import type {
  BotConnectedAppConfigureInput,
  BotHandoff,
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
import {
  Blocks,
  BookOpen,
  Bot as BotIcon,
  Brain,
  Clock3,
  Globe2,
  MessagesSquare,
} from "lucide-react";
import { createElement, useState } from "react";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { cn } from "~/lib/utils";
import { lucideIconByName } from "~/lib/lucideIconByName";
import { Badge } from "~/components/ui/badge";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Separator } from "~/components/ui/separator";
import { useConfigureBotConnectedApp } from "~/state/bots";

import { BotBrowserTab } from "./BotBrowserTab";
import { BotEcosystemTab, type BotEcosystemTabProps } from "./BotEcosystemTab";
import { BotMemoryTab } from "./BotMemoryTab";
import { BotPlaybooksTab } from "./BotPlaybooksTab";
import { BotSchedulesTab } from "./BotSchedulesTab";
import { BotThreadsTab } from "./BotThreadsTab";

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
  readonly onUpdateRuntimeMode?: (mode: RuntimeMode) => BotWorkspaceActionResult;
  readonly onAddSkill?: (name: string) => BotWorkspaceActionResult;
  readonly onRemoveSkill?: (name: string) => BotWorkspaceActionResult;
  readonly onSetConnectedAppGranted?: (appId: string, granted: boolean) => BotWorkspaceActionResult;
  readonly onConfigureApp?: (input: BotConnectedAppConfigureInput) => BotWorkspaceActionResult;
}

const WORKSPACE_TABS = [
  {
    id: "threads",
    label: msg("Threads"),
    fullLabel: msg("Threads & Handoffs"),
    icon: MessagesSquare,
  },
  { id: "memory", label: msg("Memory"), fullLabel: msg("Memory"), icon: Brain },
  {
    id: "browser",
    label: msg("Browser"),
    fullLabel: msg("Browser & Show Me"),
    icon: Globe2,
  },
  { id: "playbooks", label: msg("Playbooks"), fullLabel: msg("Playbooks"), icon: BookOpen },
  { id: "schedules", label: msg("Schedules"), fullLabel: msg("Schedules"), icon: Clock3 },
  {
    id: "ecosystem",
    label: msg("Ecosystem"),
    fullLabel: msg("Ecosystem & Apps"),
    icon: Blocks,
  },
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

function BotAvatarGlyph({ avatar }: { readonly avatar: BotSummary["avatar"] }) {
  if (avatar.kind !== "icon") return <span className="text-sm font-medium">{avatar.value}</span>;
  return createElement(lucideIconByName(avatar.value) ?? BotIcon, { className: "size-4" });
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
    threads: props.managedThreads.length,
    memory: props.memoryFiles.filter((file) => file.kind !== "playbook").length,
    browser: recordingCount(props.recording),
    playbooks: props.playbooks.length,
    schedules: props.schedules.length,
    ecosystem: props.bot.assignedProjectIds.length,
  };

  return (
    <section
      aria-label={gt("Bot workspace inspector")}
      className={cn("flex h-full min-h-0 flex-col bg-background", props.className)}
    >
      <header className="shrink-0 px-3 pt-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-secondary-foreground">
            <BotAvatarGlyph avatar={props.bot.avatar} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="min-w-0 truncate text-sm font-semibold text-foreground">
                {props.bot.name}
              </h2>
              <Badge variant={activityVariant(props.bot.activity)} size="sm">
                {messages(ACTIVITY_LABELS[props.bot.activity])}
              </Badge>
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {props.bot.title ?? `@${props.bot.handle}`}
            </p>
          </div>
        </div>
      </header>

      <div className="shrink-0 px-2 py-2">
        <div
          aria-label={gt("Bot workspace sections")}
          className="flex gap-1 overflow-x-auto pb-1"
          role="tablist"
        >
          {WORKSPACE_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = tab.id === activeTab;
            const count = counts[tab.id];
            return (
              <button
                aria-controls={`bot-workspace-panel-${tab.id}`}
                aria-label={messages(tab.fullLabel)}
                aria-selected={selected}
                className={cn(
                  "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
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
                <Icon className="size-3.5" />
                <span className="max-w-24 truncate">{messages(tab.label)}</span>
                {count > 0 ? (
                  <Badge size="sm" variant={selected ? "secondary" : "outline"}>
                    {count}
                  </Badge>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      <Separator />

      <div className="min-h-0 flex-1">
        <ScrollArea className="h-full">
          <div className="p-3">
            {activeTab === "threads" ? (
              <div
                aria-labelledby="bot-workspace-tab-threads"
                id="bot-workspace-panel-threads"
                role="tabpanel"
              >
                <BotThreadsTab
                  handoffs={props.handoffs}
                  loading={props.loading}
                  managedThreads={props.managedThreads}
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
                    onUpdateRuntimeMode={props.onUpdateRuntimeMode}
                    projects={props.projects}
                  />
                )}
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </div>
    </section>
  );
}
