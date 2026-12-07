import type {
  BotAvatar,
  BotBeePersonality,
  BotCreateInput,
  BotRecord,
  BotTemplate,
  BotUpdateInput,
  BrowserProfile,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  RuntimeMode,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon, BlocksIcon, FileTextIcon, PaletteIcon } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";

import { AgyBotProfileV2Section } from "~/agy/bots";
import { cn } from "~/lib/utils";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { BotBeeAvatar } from "./bee/BotBeeAvatar";
import { resolveBotAvatarColor, type BotAvatarSemanticColor } from "./BotAvatarBadge";
import {
  AVATAR_EMOJIS,
  BotCapabilitiesSection,
  BotIdentitySection,
  BotRoleInstructionsSection,
  DEFAULT_BROWSER_PROFILE_VALUE,
  NEW_BROWSER_PROFILE_VALUE,
  type BotEditorConnectedAppOption,
  type BotEditorProjectOption,
} from "./BotEditorSections";
import { BOT_RUNTIME_MODE_LABELS } from "./botRuntimeModes";
import { BotStarterGallery, findBotStarterPreset, type BotStarterKey } from "./BotStarterGallery";
import { rovingIndexForKey } from "./rovingIndex";

export type { BotEditorConnectedAppOption, BotEditorProjectOption };

export interface BotEditorDialogProps {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly environmentId?: EnvironmentId | undefined;
  readonly initialBot?: BotRecord | undefined;
  readonly initialStarter?: BotStarterKey | undefined;
  readonly projects: readonly BotEditorProjectOption[];
  readonly browserProfiles: readonly BrowserProfile[];
  readonly connectedApps: readonly BotEditorConnectedAppOption[];
  /** Rejects with the reason the bot could not be saved; the dialog stays open to show it. */
  readonly onSubmit: (input: BotCreateInput | BotUpdateInput) => Promise<void>;
  readonly onClose: () => void;
  /** Offers a new profile named after the bot, created only when the bot is saved. */
  readonly onCreateBrowserProfile?:
    | ((botName: string) => Promise<BrowserProfile | null>)
    | undefined;
}

type EditTabId = "identity" | "role" | "capabilities";

const EDIT_TABS = [
  {
    id: "identity",
    label: msg({ context: "bot editor tab" })`Identity & Bee`,
    icon: PaletteIcon,
  },
  {
    id: "role",
    label: msg({ context: "bot editor tab" })`Instructions & Role`,
    icon: FileTextIcon,
  },
  {
    id: "capabilities",
    label: msg({ context: "bot editor tab" })`Capabilities & Access`,
    icon: BlocksIcon,
  },
] as const satisfies readonly {
  readonly id: EditTabId;
  readonly label: string | Msg;
  readonly icon: typeof PaletteIcon;
}[];

function slugifyBotHandle(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "")
    .slice(0, 32)
    .replace(/[-_]+$/, "");
}

function botMonogram(name: string): string {
  return (
    name
      .match(/[\p{L}\p{N}]/gu)
      ?.slice(0, 2)
      .join("")
      .toUpperCase() || "B"
  );
}

export function sameBeePersonality(
  left: BotBeePersonality | undefined,
  right: BotBeePersonality | undefined,
): boolean {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return left.archetype === right.archetype && left.wingTint === right.wingTint;
}

export function BotEditorDialog({
  open,
  mode,
  environmentId,
  initialBot,
  initialStarter,
  projects,
  browserProfiles,
  connectedApps,
  onSubmit,
  onClose,
  onCreateBrowserProfile,
}: BotEditorDialogProps) {
  const bodyKey = `${mode}:${initialBot?.id ?? "new"}:${initialStarter ?? "default"}`;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      {mode === "create" ? (
        <WizardPopup size="wide">
          <BotEditorBody
            key={bodyKey}
            mode={mode}
            environmentId={environmentId}
            initialBot={initialBot}
            initialStarter={initialStarter}
            projects={projects}
            browserProfiles={browserProfiles}
            connectedApps={connectedApps}
            onSubmit={onSubmit}
            onClose={onClose}
            onCreateBrowserProfile={onCreateBrowserProfile}
          />
        </WizardPopup>
      ) : (
        <DialogPopup className="w-full sm:max-w-3xl">
          <BotEditorBody
            key={bodyKey}
            mode={mode}
            environmentId={environmentId}
            initialBot={initialBot}
            initialStarter={initialStarter}
            projects={projects}
            browserProfiles={browserProfiles}
            connectedApps={connectedApps}
            onSubmit={onSubmit}
            onClose={onClose}
            onCreateBrowserProfile={onCreateBrowserProfile}
          />
        </DialogPopup>
      )}
    </Dialog>
  );
}

function BotEditorBody({
  mode,
  environmentId,
  initialBot,
  initialStarter,
  projects,
  browserProfiles,
  connectedApps,
  onSubmit,
  onClose,
  onCreateBrowserProfile,
}: Omit<BotEditorDialogProps, "open">) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const defaultStarterKey: BotStarterKey = initialStarter ?? "repo-engineer";
  const defaultPreset = findBotStarterPreset(defaultStarterKey);

  const [step, setStep] = useState(0);
  const [editTab, setEditTab] = useState<EditTabId>("identity");
  const [selectedStarter, setSelectedStarter] = useState<BotStarterKey>(defaultStarterKey);

  const [template, setTemplate] = useState<BotTemplate | null>(
    mode === "edit" ? (initialBot?.template ?? null) : defaultPreset.template,
  );
  const [canCreateBots, setCanCreateBots] = useState(initialBot?.canCreateBots ?? false);
  const [name, setName] = useState(
    mode === "edit" ? (initialBot?.name ?? "") : defaultPreset.defaultName,
  );
  const [handle, setHandle] = useState(
    mode === "edit" ? (initialBot?.handle ?? "") : defaultPreset.defaultHandle,
  );
  const [handleTouched, setHandleTouched] = useState(mode === "edit");
  const [title, setTitle] = useState(
    mode === "edit"
      ? (initialBot?.title ?? "")
      : defaultPreset.defaultTitle
        ? resolveMessage(defaultPreset.defaultTitle)
        : "",
  );
  const [description, setDescription] = useState(
    mode === "edit"
      ? (initialBot?.description ?? "")
      : defaultPreset.defaultDescription
        ? resolveMessage(defaultPreset.defaultDescription)
        : "",
  );
  const [rolePrompt, setRolePrompt] = useState(
    mode === "edit" ? (initialBot?.rolePrompt ?? "") : defaultPreset.rolePrompt,
  );
  const [avatarKind, setAvatarKind] = useState<BotAvatar["kind"]>(
    mode === "edit" ? (initialBot?.avatar.kind ?? "monogram") : defaultPreset.avatar.kind,
  );
  const [avatarValue, setAvatarValue] = useState(
    mode === "edit"
      ? (initialBot?.avatar.value ?? botMonogram(initialBot?.name ?? ""))
      : defaultPreset.avatar.value,
  );
  const [avatarValueTouched, setAvatarValueTouched] = useState(mode === "edit");
  const [avatarColor, setAvatarColor] = useState<BotAvatarSemanticColor>(
    resolveBotAvatarColor(
      mode === "edit" ? (initialBot?.avatar.color ?? "accent") : defaultPreset.avatar.color,
    ),
  );
  const [beePersonality, setBeePersonality] = useState<BotBeePersonality | undefined>(
    mode === "edit" ? initialBot?.bee : defaultPreset.bee,
  );
  const [assignedProjectIds, setAssignedProjectIds] = useState<readonly ProjectId[]>(
    initialBot?.assignedProjectIds ?? [],
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode | null>(
    mode === "edit" ? (initialBot?.defaultRuntimeMode ?? null) : defaultPreset.defaultRuntimeMode,
  );
  const [preferredModel, setPreferredModel] = useState<ModelSelection | null>(
    initialBot?.preferredModelSelection ?? null,
  );
  const [browserProfileId, setBrowserProfileId] = useState(
    initialBot?.browserProfileId ?? DEFAULT_BROWSER_PROFILE_VALUE,
  );
  const [connectedAppIds, setConnectedAppIds] = useState<readonly string[]>(
    initialBot?.connectedAppIds ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const avatar: BotAvatar = { kind: avatarKind, value: avatarValue, color: avatarColor };
  const isHatchTemplate = template === "hatch";
  const selectedStarterPreset = findBotStarterPreset(selectedStarter);

  const applyStarter = (key: BotStarterKey) => {
    const preset = findBotStarterPreset(key);
    setSelectedStarter(key);
    setTemplate(preset.template);
    setName(preset.defaultName);
    setHandle(preset.defaultHandle);
    setHandleTouched(false);
    setTitle(preset.defaultTitle ? resolveMessage(preset.defaultTitle) : "");
    setDescription(preset.defaultDescription ? resolveMessage(preset.defaultDescription) : "");
    setRolePrompt(preset.rolePrompt);
    setAvatarKind(preset.avatar.kind);
    setAvatarValue(preset.avatar.value);
    setAvatarColor(preset.avatar.color);
    setAvatarValueTouched(false);
    setBeePersonality(preset.bee);
    setRuntimeMode(preset.defaultRuntimeMode);
    setError(null);
  };

  const updateName = (nextName: string) => {
    setName(nextName);
    if (!handleTouched) setHandle(slugifyBotHandle(nextName));
    if (!avatarValueTouched && avatarKind === "monogram") setAvatarValue(botMonogram(nextName));
  };

  const updateHandle = (nextHandle: string) => {
    setHandleTouched(true);
    setHandle(nextHandle);
  };

  const updateAvatarKind = (kind: BotAvatar["kind"]) => {
    setAvatarKind(kind);
    if (avatarValueTouched) return;
    setAvatarValue(
      kind === "emoji" ? AVATAR_EMOJIS[0] : kind === "icon" ? "bot" : botMonogram(name),
    );
  };

  const updateAvatarValue = (nextValue: string) => {
    setAvatarValueTouched(true);
    setAvatarValue(nextValue);
  };

  const validateIdentity = (): boolean => {
    const trimmedName = name.trim();
    const normalizedHandle = slugifyBotHandle(handle);
    if (!trimmedName || !normalizedHandle || !avatarValue.trim()) {
      setError(gt`Enter a name, a valid handle and an avatar.`);
      return false;
    }
    return true;
  };

  const resolveBrowserProfileId = async (botName: string): Promise<string | null> => {
    if (browserProfileId === DEFAULT_BROWSER_PROFILE_VALUE) return null;
    if (browserProfileId !== NEW_BROWSER_PROFILE_VALUE) return browserProfileId;
    const profile = await onCreateBrowserProfile?.(botName);
    if (!profile) {
      throw new Error(gt`Could not create a browser profile. Remove one in Settings.`);
    }
    // Keep the new profile chosen if saving the bot fails, so a retry does not create another.
    setBrowserProfileId(profile.id);
    return profile.id;
  };

  const save = async () => {
    const trimmedName = name.trim();
    const normalizedHandle = slugifyBotHandle(handle);
    if (!trimmedName || !normalizedHandle || !avatarValue.trim()) {
      setError(gt`Enter a name, a valid handle and an avatar.`);
      if (mode === "edit") setEditTab("identity");
      return;
    }
    const selectedBrowserProfileId = await resolveBrowserProfileId(trimmedName);
    const shared = {
      name: trimmedName,
      handle: normalizedHandle,
      avatar: { ...avatar, value: avatarValue.trim() },
      preferredModelSelection: preferredModel,
      defaultRuntimeMode: runtimeMode,
      assignedProjectIds: [...assignedProjectIds],
      connectedAppIds: [...connectedAppIds],
      browserProfileId: selectedBrowserProfileId,
    };
    if (mode === "edit" && initialBot) {
      const beeChanged = !sameBeePersonality(beePersonality, initialBot.bee);
      await onSubmit({
        ...shared,
        id: initialBot.id,
        title: title.trim() || null,
        description: description.trim() || null,
        ...(beeChanged ? { bee: beePersonality ?? null } : {}),
        ...(rolePrompt === initialBot.rolePrompt ? {} : { rolePrompt }),
        ...(canCreateBots === (initialBot.canCreateBots ?? false) ? {} : { canCreateBots }),
      });
    } else {
      await onSubmit({
        ...shared,
        rolePrompt,
        ...(beePersonality === undefined ? {} : { bee: beePersonality }),
        ...(template === null ? {} : { template }),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
      });
    }
    onClose();
  };

  const runAsyncSave = (work: () => Promise<void>) => {
    if (saving) return;
    setError(null);
    setSaving(true);
    void work()
      .catch((cause: unknown) =>
        setError(thrownErrorMessage(cause, resolveMessage) ?? gt`The bot could not be saved.`),
      )
      .finally(() => setSaving(false));
  };

  const quickLaunchHatch = () => {
    const hatchPreset = findBotStarterPreset("hatch");
    applyStarter("hatch");
    runAsyncSave(async () => {
      await onSubmit({
        template: "hatch",
        name: hatchPreset.defaultName,
        handle: hatchPreset.defaultHandle,
        title: resolveMessage(hatchPreset.defaultTitle),
        description: resolveMessage(hatchPreset.defaultDescription),
        rolePrompt: hatchPreset.rolePrompt,
        avatar: hatchPreset.avatar,
        ...(hatchPreset.bee === undefined ? {} : { bee: hatchPreset.bee }),
        preferredModelSelection: null,
        defaultRuntimeMode: null,
        assignedProjectIds: [],
        connectedAppIds: [],
        browserProfileId: null,
      });
      onClose();
    });
  };

  const goToStep = (nextStep: number) => {
    setError(null);
    if (nextStep === 2 && !validateIdentity()) {
      setStep(1);
      return;
    }
    setStep(nextStep);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mode === "create" && step < 2) {
      if (step === 1 && !validateIdentity()) return;
      setError(null);
      setStep(step + 1);
      return;
    }
    runAsyncSave(save);
  };

  const onEditTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const currentIndex = EDIT_TABS.findIndex((tab) => tab.id === editTab);
    const nextIndex = rovingIndexForKey(currentIndex, EDIT_TABS.length, event.key);
    if (nextIndex === null) return;
    const nextTab = EDIT_TABS[nextIndex];
    if (!nextTab) return;
    event.preventDefault();
    setEditTab(nextTab.id);
    document.getElementById(`bot-editor-tab-${nextTab.id}`)?.focus();
  };

  if (mode === "create") {
    const wizardSteps = [
      gt({ context: "bot creation wizard step" })`Starter`,
      gt({ context: "bot creation wizard step" })`Identity & Bee`,
      gt({ context: "bot creation wizard step" })`Capabilities`,
    ];
    const wizardSummaries = [
      resolveMessage(selectedStarterPreset.label),
      name.trim() || null,
      null,
    ];

    return (
      <form onSubmit={submit} className="flex min-h-0 flex-col">
        <WizardHeader
          title={<T>New bot</T>}
          description={
            <T>Pick a starter, shape its bee personality, and grant only what it needs.</T>
          }
        >
          <div className="pt-1">
            <WizardSteps
              steps={wizardSteps}
              currentStep={step}
              summaries={wizardSummaries}
              showSummaries
              onStepChange={goToStep}
              isStepDisabled={(targetStep) =>
                targetStep === 2 &&
                (!name.trim() || !slugifyBotHandle(handle) || !avatarValue.trim())
              }
            />
          </div>
        </WizardHeader>

        <WizardPanel>
          {step === 0 ? (
            <BotStarterGallery
              selectedKey={selectedStarter}
              saving={saving}
              onSelect={applyStarter}
              onQuickLaunchHatch={quickLaunchHatch}
            />
          ) : step === 1 ? (
            <div className="space-y-4">
              <BotIdentitySection
                template={template}
                name={name}
                handle={handle}
                title={title}
                description={description}
                avatar={avatar}
                avatarColor={avatarColor}
                bee={beePersonality}
                onNameChange={updateName}
                onHandleChange={updateHandle}
                onTitleChange={setTitle}
                onDescriptionChange={setDescription}
                onAvatarKindChange={updateAvatarKind}
                onAvatarValueChange={updateAvatarValue}
                onAvatarColorChange={setAvatarColor}
                onBeeChange={setBeePersonality}
              />
              <BotRoleInstructionsSection
                isHatchTemplate={isHatchTemplate}
                rolePrompt={rolePrompt}
                onRolePromptChange={setRolePrompt}
                compact
              />
            </div>
          ) : (
            <div className="space-y-4">
              {/* Launch preview strip */}
              <div className="flex items-center gap-3.5 rounded-xl border border-border/70 bg-card/60 p-3">
                <BotBeeAvatar
                  bot={{
                    ...(template !== null ? { template } : {}),
                    name,
                    handle,
                    title,
                    avatar,
                    bee: beePersonality,
                  }}
                  color={avatarColor}
                  mood="celebrating"
                  tier="card"
                  size={48}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-semibold text-foreground text-sm">
                      {name.trim() || gt`Untitled bot`}
                    </span>
                    {slugifyBotHandle(handle) ? (
                      <span className="font-mono text-muted-foreground text-xs">
                        {`@${slugifyBotHandle(handle)}`}
                      </span>
                    ) : null}
                    {runtimeMode ? (
                      <Badge size="sm" variant="secondary">
                        {resolveMessage(BOT_RUNTIME_MODE_LABELS[runtimeMode])}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="truncate text-muted-foreground text-xs">
                    {title.trim() || description.trim() || gt`Ready to join your hive.`}
                  </p>
                </div>
              </div>

              <BotCapabilitiesSection
                showFactoryGrant={false}
                canCreateBots={canCreateBots}
                onCanCreateBotsChange={setCanCreateBots}
                preferredModel={preferredModel}
                onPreferredModelChange={setPreferredModel}
                runtimeMode={runtimeMode}
                onRuntimeModeChange={setRuntimeMode}
                browserProfileId={browserProfileId}
                onBrowserProfileIdChange={setBrowserProfileId}
                browserProfiles={browserProfiles}
                canCreateBrowserProfile={onCreateBrowserProfile !== undefined}
                projects={projects}
                assignedProjectIds={assignedProjectIds}
                onAssignedProjectIdsChange={setAssignedProjectIds}
                connectedApps={connectedApps}
                connectedAppIds={connectedAppIds}
                onConnectedAppIdsChange={setConnectedAppIds}
              />
            </div>
          )}

          {error ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </WizardPanel>

        <WizardFooter
          leading={
            step > 0 ? (
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => goToStep(step - 1)}
              >
                <ArrowLeftIcon aria-hidden />
                <T>Back</T>
              </Button>
            ) : undefined
          }
        >
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          {step < 2 ? (
            <Button type="submit" disabled={saving}>
              <T>Next</T>
              <ArrowRightIcon aria-hidden />
            </Button>
          ) : (
            <Button type="submit" disabled={saving}>
              <T>Create bot</T>
            </Button>
          )}
        </WizardFooter>
      </form>
    );
  }

  const accessSummaryCount = assignedProjectIds.length + connectedAppIds.length;

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-col">
      <DialogHeader>
        <div className="flex items-center gap-3.5 pe-8">
          <BotBeeAvatar
            bot={{
              ...(template !== null ? { template } : {}),
              name,
              handle,
              title,
              avatar,
              bee: beePersonality,
            }}
            color={avatarColor}
            mood="idle"
            tier="card"
            size={48}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>
                <T>Edit bot</T>
              </DialogTitle>
              {slugifyBotHandle(handle) ? (
                <span className="font-mono text-muted-foreground text-xs">
                  {`@${slugifyBotHandle(handle)}`}
                </span>
              ) : null}
            </div>
            <DialogDescription>
              <span className="block truncate">
                {title.trim() || description.trim() || (
                  <T>A teammate with its own role, memory, projects and tools.</T>
                )}
              </span>
            </DialogDescription>
          </div>
        </div>

        <div
          role="tablist"
          aria-label={gt`Bot settings sections`}
          className="mt-2 grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-background p-1 ring-1 ring-inset ring-border/70"
        >
          {EDIT_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = tab.id === editTab;
            return (
              <button
                key={tab.id}
                id={`bot-editor-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`bot-editor-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onKeyDown={onEditTabKeyDown}
                onClick={() => setEditTab(tab.id)}
                className={cn(
                  "flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:text-sm",
                  selected
                    ? "bg-card text-foreground shadow-xs ring-1 ring-inset ring-border/70"
                    : "text-muted-foreground hover:bg-card/60 hover:text-foreground",
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{resolveMessage(tab.label)}</span>
                {tab.id === "capabilities" && accessSummaryCount > 0 ? (
                  <Badge size="sm" variant="secondary">
                    {accessSummaryCount}
                  </Badge>
                ) : null}
              </button>
            );
          })}
        </div>
      </DialogHeader>

      <DialogPanel>
        <div
          id={`bot-editor-panel-${editTab}`}
          role="tabpanel"
          aria-labelledby={`bot-editor-tab-${editTab}`}
          className="space-y-4"
        >
          {editTab === "identity" ? (
            <BotIdentitySection
              template={template}
              name={name}
              handle={handle}
              title={title}
              description={description}
              avatar={avatar}
              avatarColor={avatarColor}
              bee={beePersonality}
              onNameChange={updateName}
              onHandleChange={updateHandle}
              onTitleChange={setTitle}
              onDescriptionChange={setDescription}
              onAvatarKindChange={updateAvatarKind}
              onAvatarValueChange={updateAvatarValue}
              onAvatarColorChange={setAvatarColor}
              onBeeChange={setBeePersonality}
            />
          ) : editTab === "role" ? (
            <BotRoleInstructionsSection
              isHatchTemplate={isHatchTemplate}
              rolePrompt={rolePrompt}
              onRolePromptChange={setRolePrompt}
            />
          ) : (
            <>
              <BotCapabilitiesSection
                showFactoryGrant
                canCreateBots={canCreateBots}
                onCanCreateBotsChange={setCanCreateBots}
                preferredModel={preferredModel}
                onPreferredModelChange={setPreferredModel}
                runtimeMode={runtimeMode}
                onRuntimeModeChange={setRuntimeMode}
                browserProfileId={browserProfileId}
                onBrowserProfileIdChange={setBrowserProfileId}
                browserProfiles={browserProfiles}
                canCreateBrowserProfile={onCreateBrowserProfile !== undefined}
                projects={projects}
                assignedProjectIds={assignedProjectIds}
                onAssignedProjectIdsChange={setAssignedProjectIds}
                connectedApps={connectedApps}
                connectedAppIds={connectedAppIds}
                onConnectedAppIdsChange={setConnectedAppIds}
              />
              {mode === "edit" && initialBot && environmentId ? (
                <AgyBotProfileV2Section
                  environmentId={environmentId}
                  botId={initialBot.id}
                  connectedApps={connectedApps.map((app) => ({ id: app.id, name: app.name }))}
                  hideWhenUnavailable
                />
              ) : null}
            </>
          )}

          {error ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      </DialogPanel>

      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button disabled={saving} type="submit">
          <T>Save</T>
        </Button>
      </DialogFooter>
    </form>
  );
}
