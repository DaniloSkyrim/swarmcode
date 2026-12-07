import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type AgyBotArchetypeSpec,
  type BotId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var, plural, part } from "gt-react";
import { ArchiveIcon, HexagonIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import {
  AgyHatchDialog,
  AgyHiveHatchStudioButton,
  ConnectedAgyHivePresenceOverviewBar,
  useSeedAgyConversationalHatchDraft,
} from "~/agy/bots";
import { useCreateBotOnEnvironment } from "~/state/agyBotsV2";
import { isElectron } from "~/env";
import { providerInstanceEntriesFor } from "~/providerInstances";
import {
  archivedBotsListAtom,
  botsDefaultModelSelectionAtom,
  botsListAtom,
  botsListStatusAtom,
  openCreateBotDialog,
  type EnvironmentBot,
  useBotEnvironmentIds,
  useBotsSupported,
  useCreateBot,
  useDeleteBot,
  usePrimaryBotsSupported,
  useUpdateBot,
} from "~/state/bots";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { usePrimarySettings } from "~/hooks/useSettings";
import { buildThreadRouteParams } from "~/threadRoutes";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BotBeeAvatar } from "./bee/BotBeeAvatar";
import { withEffectiveBotActivity } from "./botActivity";
import {
  BOT_FLEET_LIMIT,
  filterHiveBots,
  HATCH_BOT_CREATE_INPUT,
  sortHiveBots,
  summarizeHiveFleet,
  type HiveBot,
} from "./botHive.logic";
import { BotHiveCard } from "./BotHiveCard";
import {
  describeBotModelSelection,
  resolveBotInheritedModelSelection,
} from "./BotModelPicker.logic";
import { BotWaitingDeck } from "./BotWaitingDeck";

type HiveViewTab = "active" | "archived";

function useResolvedBotModelLabel(bot: EnvironmentBot): string | null {
  const providersByEnvironment = useEnvironmentProviders();
  const { environments } = useEnvironments();
  const primarySettings = usePrimarySettings();
  const botsDefault = useAtomValue(botsDefaultModelSelectionAtom(bot.environmentId));
  const providers = providersByEnvironment.get(bot.environmentId) ?? [];
  const environmentDefault =
    environments.find((candidate) => candidate.environmentId === bot.environmentId)?.serverConfig
      ?.settings.defaultModelSelection ?? null;
  const effectiveSelection =
    bot.preferredModelSelection ??
    resolveBotInheritedModelSelection({
      botsDefault,
      environmentDefault,
      providers,
    });
  if (effectiveSelection === null) return null;
  const entries = providerInstanceEntriesFor(providers, primarySettings, null);
  return describeBotModelSelection(effectiveSelection, entries);
}

/** Per-bot card wrapper that binds mutations to the bot's own environment. */
function ConnectedBotHiveCard({
  bot,
  machineLabel,
  archived,
  onOpenChat,
  onManage,
  onRequestDelete,
}: {
  readonly bot: HiveBot;
  readonly machineLabel: string | null;
  readonly archived: boolean;
  readonly onOpenChat: (bot: HiveBot) => void;
  readonly onManage?: (bot: HiveBot) => void;
  readonly onRequestDelete?: (bot: HiveBot) => void;
}) {
  const gt = useGT();
  const updateBot = useUpdateBot(bot.environmentId);
  const modelLabel = useResolvedBotModelLabel(bot);
  const [busy, setBusy] = useState(false);

  const runArchiveToggle = async (nextArchived: boolean) => {
    if (busy) return;
    setBusy(true);
    const result = await updateBot({ id: bot.id, archived: nextArchived });
    setBusy(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: nextArchived ? gt`Could not archive bot` : gt`Could not restore bot`,
        description: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: nextArchived
          ? gt`Archived ${{ name: bot.name }}`
          : gt`Restored ${{ name: bot.name }}`,
      });
    }
  };

  return (
    <BotHiveCard
      bot={bot}
      modelLabel={modelLabel}
      machineLabel={machineLabel}
      archived={archived}
      busy={busy}
      onOpenChat={onOpenChat}
      onManage={onManage}
      onArchive={archived ? undefined : () => void runArchiveToggle(true)}
      onRestore={archived ? () => void runArchiveToggle(false) : undefined}
      onRequestDelete={archived ? onRequestDelete : undefined}
    />
  );
}

function DeleteArchivedBotDialog({
  bot,
  onClose,
}: {
  readonly bot: EnvironmentBot | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const deleteBot = useDeleteBot(bot?.environmentId ?? null);
  const [deleting, setDeleting] = useState(false);

  const confirmDelete = async () => {
    if (bot === null || deleting) return;
    setDeleting(true);
    const result = await deleteBot({ id: bot.id });
    setDeleting(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not delete bot`,
        description: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Deleted ${{ name: bot.name }}`,
      });
      onClose();
    }
  };

  return (
    <AlertDialog open={bot !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Delete bot permanently?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {bot === null ? null : (
              <T>
                This permanently deletes <Var>{bot.name}</Var> (@<Var>{bot.handle}</Var>) and frees
                its slot in your hive fleet. This action cannot be undone.
              </T>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            variant="destructive"
            disabled={deleting}
            data-testid="bot-hive-confirm-delete-button"
            onClick={() => void confirmDelete()}
          >
            {deleting ? <Spinner /> : null}
            <T>Delete permanently</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** Subscribes to `includeArchived: true` only while the Archived view is open. */
function ArchivedBotsGrid({
  query,
  environmentFilter,
  machineLabelFor,
  onOpenChat,
  onRequestDelete,
}: {
  readonly query: string;
  readonly environmentFilter: EnvironmentId | null;
  readonly machineLabelFor: (environmentId: EnvironmentId) => string | null;
  readonly onOpenChat: (bot: HiveBot) => void;
  readonly onRequestDelete: (bot: HiveBot) => void;
}) {
  const archivedBots = withEffectiveBotActivity(useAtomValue(archivedBotsListAtom), []);
  const archivedStatus = useAtomValue(botsListStatusAtom);
  const filtered = sortHiveBots(
    filterHiveBots(archivedBots, { query, environmentId: environmentFilter }),
  );

  if (archivedStatus === "loading" && archivedBots.length === 0) {
    return (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <Skeleton className="h-44" />
        <Skeleton className="h-44" />
      </div>
    );
  }

  if (archivedBots.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ArchiveIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <T>No archived bots</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Archived bots appear here so you can restore them anytime or delete them to free fleet
              slots.
            </T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (filtered.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>
            <T>No archived bots match your filter</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Try clearing the search query or switching environments.</T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="space-y-3" data-testid="bot-hive-archived-section">
      <p className="text-xs text-muted-foreground">
        <T>
          Archived bots still count toward the <Var>{BOT_FLEET_LIMIT}</Var>-bot fleet limit. Restore
          a bot to bring it back or delete it permanently to free a slot.
        </T>
      </p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map((bot) => (
          <ConnectedBotHiveCard
            key={bot.id}
            bot={bot}
            machineLabel={machineLabelFor(bot.environmentId)}
            archived
            onOpenChat={onOpenChat}
            onRequestDelete={onRequestDelete}
          />
        ))}
      </div>
    </div>
  );
}

function EmptyHiveOnboarding({
  canCreate,
  hatching,
  onHatchFirstBot,
  onCreateCustomBot,
}: {
  readonly canCreate: boolean;
  readonly hatching: boolean;
  readonly onHatchFirstBot: () => void;
  readonly onCreateCustomBot: () => void;
}) {
  return (
    <Empty size="default" data-testid="bot-hive-empty-onboarding">
      <EmptyMedia>
        <div className="flex items-end justify-center gap-3">
          <BotBeeAvatar
            archetype="worker"
            wingTint="ice"
            color="info"
            mood="idle"
            tier="card"
            size={56}
          />
          <BotBeeAvatar
            archetype="alchemist"
            wingTint="mint"
            color="success"
            mood="idle"
            tier="hero"
            size={84}
            playOnMount
          />
          <BotBeeAvatar
            archetype="scout"
            wingTint="honey"
            color="warning"
            mood="idle"
            tier="card"
            size={56}
          />
        </div>
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>Welcome to your Bots Hive</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            Hatch a specialist bee bot to own repositories, run scheduled checks, manage threads,
            and keep persistent memory across sessions.
          </T>
        </EmptyDescription>
      </EmptyHeader>
      {canCreate ? (
        <EmptyContent>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              size="sm"
              variant="default"
              disabled={hatching}
              data-testid="bot-hive-hatch-cta"
              onClick={onHatchFirstBot}
            >
              {hatching ? <Spinner /> : <HexagonIcon aria-hidden />}
              <T>Hatch your first bot</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={hatching}
              data-testid="bot-hive-create-custom-cta"
              onClick={onCreateCustomBot}
            >
              <PlusIcon aria-hidden />
              <T>Create custom bot</T>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>Hatch designs new bots with you and audits your hive fleet on demand.</T>
          </p>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export function BotHiveHubView() {
  const gt = useGT();
  const navigate = useNavigate();
  const supported = useBotsSupported();
  const canCreate = usePrimaryBotsSupported();
  const botEnvironmentIds = useBotEnvironmentIds();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const rawBots = useAtomValue(botsListAtom);
  const listStatus = useAtomValue(botsListStatusAtom);
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const createBot = useCreateBot();
  const createBotOnEnvironment = useCreateBotOnEnvironment();
  const seedConversationalHatchDraft = useSeedAgyConversationalHatchDraft();

  const [viewTab, setViewTab] = useState<HiveViewTab>("active");
  const [query, setQuery] = useState("");
  const [environmentFilter, setEnvironmentFilter] = useState<EnvironmentId | null>(null);
  const [hatching, setHatching] = useState(false);
  const [hatchDialogOpen, setHatchDialogOpen] = useState(false);
  const [pendingDeleteBot, setPendingDeleteBot] = useState<EnvironmentBot | null>(null);

  const effectiveBots = withEffectiveBotActivity(rawBots, threads);
  const activeBots = effectiveBots.filter((bot) => bot.archivedAt === null);
  const summary = summarizeHiveFleet(activeBots);
  const filteredActiveBots = sortHiveBots(
    filterHiveBots(activeBots, { query, environmentId: environmentFilter }),
  );

  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const machineLabelFor = (environmentId: EnvironmentId): string | null =>
    environmentId === primaryEnvironmentId
      ? null
      : (environmentLabelById.get(environmentId) ?? null);

  const projectTitleByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title] as const),
  );
  const threadByKey = new Map(
    threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const),
  );

  const threadContextByKey = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const thread = threadByKey.get(`${environmentId}:${threadId}`);
    if (!thread) return undefined;
    const projectTitle = thread.projectId
      ? projectTitleByKey.get(`${environmentId}:${thread.projectId}`)
      : undefined;
    return { title: thread.title, projectTitle };
  };

  const openBotWorkspace = (botId: BotId) => {
    void navigate({ to: "/bots/$botId", params: { botId } });
  };

  const openBotManage = (botId: BotId) => {
    void navigate({
      to: "/bots/$botId",
      params: { botId },
      search: { manage: "threads" },
    });
  };

  const openWaitingThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId }),
    });
  };

  const hatchFirstBot = async (target?: {
    readonly environmentId: EnvironmentId;
    readonly archetype: AgyBotArchetypeSpec | null;
  }) => {
    if (!canCreate || hatching) return;
    setHatching(true);
    const targetEnvironmentId = target?.environmentId ?? primaryEnvironmentId;
    const targetArchetype = target?.archetype ?? null;
    const existingHatch =
      targetEnvironmentId === null
        ? undefined
        : activeBots.find(
            (bot) => bot.environmentId === targetEnvironmentId && bot.template === "hatch",
          );
    if (existingHatch !== undefined) {
      await seedConversationalHatchDraft({
        environmentId: existingHatch.environmentId,
        botId: existingHatch.id,
        mainThreadId: existingHatch.mainThreadId,
        archetype: targetArchetype,
      });
      setHatching(false);
      openBotWorkspace(existingHatch.id);
      return;
    }
    const createInput =
      targetArchetype === null
        ? HATCH_BOT_CREATE_INPUT
        : {
            ...HATCH_BOT_CREATE_INPUT,
            title: targetArchetype.name,
            description: targetArchetype.tagline,
          };
    const result =
      targetEnvironmentId !== null && targetEnvironmentId !== primaryEnvironmentId
        ? await createBotOnEnvironment({
            environmentId: targetEnvironmentId,
            input: createInput,
          })
        : await createBot(createInput);
    setHatching(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not hatch bot`,
        description: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (result._tag === "Success") {
      const created = (
        result.value as { bot?: { id?: BotId; mainThreadId?: ThreadId | null } } | undefined
      )?.bot;
      if (created?.id !== undefined) {
        if (targetEnvironmentId !== null) {
          await seedConversationalHatchDraft({
            environmentId: targetEnvironmentId,
            botId: created.id,
            mainThreadId: created.mainThreadId ?? null,
            archetype: targetArchetype,
          });
        }
        openBotWorkspace(created.id);
      }
    }
  };

  const mainArea = workspaceAreaProps("main", 1, gt`Bots Hive`);

  return (
    <SidebarInset {...mainArea} className="flex min-h-0 flex-1 flex-col">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border/70">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <HexagonIcon aria-hidden className="size-4 shrink-0 text-warning" />
          <h1 className="truncate text-sm font-semibold text-foreground">
            <T>Bots Hive</T>
          </h1>
          {summary.active > 0 ? (
            <div className="hidden items-center gap-1.5 sm:flex">
              <Badge size="sm" variant="secondary">
                {gt`${plural({ count: summary.active }, { one: part`${{ count: summary.active }} active`, other: part`${{ count: summary.active }} active` })}`}
              </Badge>
              {summary.working > 0 ? (
                <Badge size="sm" variant="info">
                  {gt`${{ count: summary.working }} working`}
                </Badge>
              ) : null}
              {summary.waiting > 0 ? (
                <Badge size="sm" variant="warning">
                  {gt`${{ count: summary.waiting }} waiting`}
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canCreate && summary.active > 0 && !summary.hasHatch ? (
            <Button
              size="xs"
              variant="outline"
              disabled={hatching}
              onClick={() => setHatchDialogOpen(true)}
            >
              {hatching ? <Spinner /> : <HexagonIcon aria-hidden />}
              <T>Add Hatch</T>
            </Button>
          ) : null}
          {canCreate && summary.active > 0 && summary.hasHatch ? (
            <AgyHiveHatchStudioButton
              disabled={hatching}
              onClick={() => setHatchDialogOpen(true)}
            />
          ) : null}
          {canCreate ? (
            <Button
              size="xs"
              variant="default"
              data-testid="bot-hive-new-bot-button"
              onClick={openCreateBotDialog}
            >
              <PlusIcon aria-hidden />
              <T>New bot</T>
            </Button>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-5 py-5">
          {!supported ? (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HexagonIcon aria-hidden />
                </EmptyMedia>
                <EmptyTitle>
                  <T>Bots are not available on connected servers</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Connect to a server with bots enabled to manage your hive.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-52 flex-1 sm:max-w-xs">
                  <InputGroup>
                    <InputGroupAddon align="inline-start">
                      <SearchIcon aria-hidden />
                    </InputGroupAddon>
                    <InputGroupInput
                      type="search"
                      size="compact"
                      value={query}
                      aria-label={gt`Search bots`}
                      placeholder={gt`Search bots by name, handle, or role...`}
                      onValueChange={setQuery}
                    />
                  </InputGroup>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {botEnvironmentIds.length > 1 ? (
                    <ToggleGroup
                      variant="segmented"
                      value={[environmentFilter ?? "all"]}
                      onValueChange={(values) => {
                        const next = values[0];
                        if (!next || next === "all") {
                          setEnvironmentFilter(null);
                        } else {
                          setEnvironmentFilter(next as EnvironmentId);
                        }
                      }}
                    >
                      <Toggle value="all">
                        <T>All servers</T>
                      </Toggle>
                      {botEnvironmentIds.map((envId) => (
                        <Toggle key={envId} value={envId}>
                          {environmentLabelById.get(envId) ?? envId}
                        </Toggle>
                      ))}
                    </ToggleGroup>
                  ) : null}
                  <ToggleGroup
                    variant="segmented"
                    aria-label={gt`Filter bots by status`}
                    value={[viewTab]}
                    onValueChange={(values) => {
                      const next = values[0];
                      if (next === "active" || next === "archived") setViewTab(next);
                    }}
                  >
                    <Toggle value="active" data-testid="bot-hive-tab-active">
                      <T>Active</T>
                    </Toggle>
                    <Toggle value="archived" data-testid="bot-hive-tab-archived">
                      <T>Archived</T>
                    </Toggle>
                  </ToggleGroup>
                </div>
              </div>

              {viewTab === "active" ? (
                <>
                  <ConnectedAgyHivePresenceOverviewBar
                    selectedEnvironmentId={environmentFilter}
                    onSelectEnvironment={setEnvironmentFilter}
                  />
                  <BotWaitingDeck
                    bots={activeBots}
                    threads={threads}
                    threadContextByKey={threadContextByKey}
                    onOpenBot={openBotWorkspace}
                    onOpenThread={openWaitingThread}
                  />
                  {listStatus === "loading" && activeBots.length === 0 ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                      <Skeleton className="h-44" />
                      <Skeleton className="h-44" />
                      <Skeleton className="h-44" />
                    </div>
                  ) : listStatus === "error" && activeBots.length === 0 ? (
                    <Empty size="compact" data-testid="bot-hive-error-state">
                      <EmptyHeader>
                        <EmptyTitle>
                          <T>Bots could not be loaded</T>
                        </EmptyTitle>
                        <EmptyDescription>
                          <T>Check the connection to this environment and try again.</T>
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : activeBots.length === 0 ? (
                    <EmptyHiveOnboarding
                      canCreate={canCreate}
                      hatching={hatching}
                      onHatchFirstBot={() => setHatchDialogOpen(true)}
                      onCreateCustomBot={openCreateBotDialog}
                    />
                  ) : filteredActiveBots.length === 0 ? (
                    <Empty size="compact">
                      <EmptyHeader>
                        <EmptyTitle>
                          <T>No bots match your search</T>
                        </EmptyTitle>
                        <EmptyDescription>
                          <T>Try another name, handle, or archetype, or clear the search input.</T>
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <div
                      className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
                      data-testid="bot-hive-active-grid"
                    >
                      {filteredActiveBots.map((bot) => (
                        <ConnectedBotHiveCard
                          key={bot.id}
                          bot={bot}
                          machineLabel={machineLabelFor(bot.environmentId)}
                          archived={false}
                          onOpenChat={(entry) => openBotWorkspace(entry.id)}
                          onManage={(entry) => openBotManage(entry.id)}
                        />
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <ArchivedBotsGrid
                  query={query}
                  environmentFilter={environmentFilter}
                  machineLabelFor={machineLabelFor}
                  onOpenChat={(entry) => openBotWorkspace(entry.id)}
                  onRequestDelete={setPendingDeleteBot}
                />
              )}
            </>
          )}
        </div>
      </div>

      <AgyHatchDialog
        open={hatchDialogOpen}
        onClose={() => setHatchDialogOpen(false)}
        defaultEnvironmentId={environmentFilter ?? primaryEnvironmentId}
        onHatched={(result) => {
          setHatchDialogOpen(false);
          openBotWorkspace(result.bot.id);
        }}
        onStartConversationalHatch={({ environmentId, archetype }) => {
          setHatchDialogOpen(false);
          void hatchFirstBot({ environmentId, archetype });
        }}
      />
      <DeleteArchivedBotDialog bot={pendingDeleteBot} onClose={() => setPendingDeleteBot(null)} />
    </SidebarInset>
  );
}
