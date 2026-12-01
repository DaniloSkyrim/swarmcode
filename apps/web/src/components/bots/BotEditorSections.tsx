import type {
  BotAvatar,
  BotBeePersonality,
  BotTemplate,
  BrowserProfile,
  ModelSelection,
  ProjectId,
  RuntimeMode,
} from "@t3tools/contracts";
import type { BotBeeCellColorKey } from "@t3tools/shared/beePersonality";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, FlaskConicalIcon } from "lucide-react";
import { createElement, useState } from "react";

import { lucideIconByName } from "~/lib/lucideIconByName";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BotBeeStudioSection } from "./bee/BotBeeStudioSection";
import { BOT_AVATAR_COLORS, BotAvatarBadge, type BotAvatarSemanticColor } from "./BotAvatarBadge";
import { BotPreferredModelPicker } from "./BotModelPicker";
import { BOT_RUNTIME_MODE_LABELS, BOT_RUNTIME_MODES } from "./botRuntimeModes";
import { BOT_ROLE_PRESETS } from "./BotStarterGallery";

export interface BotEditorProjectOption {
  readonly id: ProjectId;
  readonly title: string;
}

export interface BotEditorConnectedAppOption {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly status?: "connected" | "available" | "needs_config";
}

export const DEFAULT_BROWSER_PROFILE_VALUE = "__bot_default_browser_profile";
export const NEW_BROWSER_PROFILE_VALUE = "__bot_new_browser_profile";
const SYSTEM_VALUE = "system";

const AVATAR_ICONS = [
  "bot",
  "brain",
  "code",
  "wrench",
  "flask-conical",
  "shield-check",
  "inbox",
  "rocket",
  "radar",
  "notebook-pen",
  "messages-square",
  "globe",
] as const;

export const AVATAR_EMOJIS = ["🤖", "🧠", "🛠️", "🧪", "🔍", "📬", "🚀", "🛡️"] as const;

const APP_STATUS_RANK: Readonly<
  Record<NonNullable<BotEditorConnectedAppOption["status"]>, number>
> = {
  connected: 0,
  available: 1,
  needs_config: 2,
};

export function sortConnectedApps(
  apps: readonly BotEditorConnectedAppOption[],
): BotEditorConnectedAppOption[] {
  return [...apps].toSorted((left, right) => {
    const leftRank = left.status ? APP_STATUS_RANK[left.status] : 3;
    const rightRank = right.status ? APP_STATUS_RANK[right.status] : 3;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return left.name.localeCompare(right.name);
  });
}

function toggleValue<Value>(values: readonly Value[], value: Value, checked: boolean): Value[] {
  return checked ? [...new Set([...values, value])] : values.filter((entry) => entry !== value);
}

export interface BotIdentitySectionProps {
  readonly template: BotTemplate | null;
  readonly name: string;
  readonly handle: string;
  readonly title: string;
  readonly description: string;
  readonly avatar: BotAvatar;
  readonly avatarColor: BotAvatarSemanticColor;
  readonly bee: BotBeePersonality | undefined;
  readonly onNameChange: (name: string) => void;
  readonly onHandleChange: (handle: string) => void;
  readonly onTitleChange: (title: string) => void;
  readonly onDescriptionChange: (description: string) => void;
  readonly onAvatarKindChange: (kind: BotAvatar["kind"]) => void;
  readonly onAvatarValueChange: (value: string) => void;
  readonly onAvatarColorChange: (color: BotAvatarSemanticColor) => void;
  readonly onBeeChange: (next: BotBeePersonality | undefined) => void;
}

export function BotIdentitySection({
  template,
  name,
  handle,
  title,
  description,
  avatar,
  avatarColor,
  bee,
  onNameChange,
  onHandleChange,
  onTitleChange,
  onDescriptionChange,
  onAvatarKindChange,
  onAvatarValueChange,
  onAvatarColorChange,
  onBeeChange,
}: BotIdentitySectionProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const [badgeControlsOpen, setBadgeControlsOpen] = useState(false);
  const readOnlyIdentity = template !== null;

  const handleCellColorChange = (nextColor: BotBeeCellColorKey) => {
    onAvatarColorChange(nextColor);
  };

  return (
    <div className="space-y-4">
      <BotBeeStudioSection
        value={bee}
        onChange={onBeeChange}
        previewBot={{
          ...(template !== null ? { template } : {}),
          name,
          handle,
          title,
          avatar,
        }}
        color={avatarColor}
        onColorChange={handleCellColorChange}
      />

      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="bot-name">{gt("Name")}</Label>
          <Input
            id="bot-name"
            value={name}
            autoComplete="off"
            readOnly={readOnlyIdentity}
            placeholder={gt("Repo Engineer")}
            onChange={(event) => onNameChange(event.currentTarget.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bot-handle">{gt("Handle")}</Label>
          <Input
            id="bot-handle"
            value={handle}
            autoComplete="off"
            readOnly={readOnlyIdentity}
            placeholder={gt("repo-engineer")}
            aria-describedby="bot-handle-hint"
            onChange={(event) => onHandleChange(event.currentTarget.value)}
          />
          <p id="bot-handle-hint" className="text-muted-foreground text-xs">
            <T>Lowercase letters, numbers, hyphens, and underscores.</T>
          </p>
        </div>
      </div>

      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="bot-title">{gt("Role title")}</Label>
          <Input
            id="bot-title"
            value={title}
            autoComplete="off"
            placeholder={gt("Repository engineer")}
            onChange={(event) => onTitleChange(event.currentTarget.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bot-description">{gt("Description")}</Label>
          <Input
            id="bot-description"
            value={description}
            autoComplete="off"
            placeholder={gt("What this bot owns")}
            onChange={(event) => onDescriptionChange(event.currentTarget.value)}
          />
        </div>
      </div>

      <Collapsible open={badgeControlsOpen} onOpenChange={setBadgeControlsOpen}>
        <div className="rounded-xl border border-border/70 bg-card/35">
          <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <div className="flex min-w-0 items-center gap-2.5">
              <BotAvatarBadge avatar={avatar} size="sm" decorative={false} label={name || handle} />
              <div className="min-w-0">
                <div className="font-medium text-foreground text-xs">
                  <T>Compact badge emblem</T>
                </div>
                <div className="truncate text-muted-foreground text-xs">
                  <T>Customize the fallback icon, emoji, or monogram used in compact lists.</T>
                </div>
              </div>
            </div>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                badgeControlsOpen && "rotate-180",
              )}
            />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="space-y-3 border-t border-border/60 px-3.5 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <BotAvatarBadge
                  avatar={avatar}
                  size="lg"
                  decorative={false}
                  label={name || handle}
                />
                <ToggleGroup
                  aria-label={gt("Avatar type")}
                  variant="segmented"
                  value={[avatar.kind]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value === "icon" || value === "emoji" || value === "monogram") {
                      onAvatarKindChange(value);
                    }
                  }}
                >
                  <Toggle value="icon">
                    <T>Icon</T>
                  </Toggle>
                  <Toggle value="emoji">
                    <T>Emoji</T>
                  </Toggle>
                  <Toggle value="monogram">
                    <T>Monogram</T>
                  </Toggle>
                </ToggleGroup>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt("Avatar color")}>
                {BOT_AVATAR_COLORS.map((color) => (
                  <button
                    key={color.value}
                    type="button"
                    aria-label={resolveMessage(color.label)}
                    aria-pressed={avatarColor === color.value}
                    className={cn(
                      "flex size-6 cursor-pointer items-center justify-center rounded-full border border-transparent outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      avatarColor === color.value && "border-foreground/60",
                    )}
                    onClick={() => onAvatarColorChange(color.value)}
                  >
                    <span className={cn("size-4 rounded-full", color.swatchClassName)} />
                  </button>
                ))}
              </div>
              {avatar.kind === "icon" ? (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt("Avatar icon")}>
                  {AVATAR_ICONS.map((iconName) => {
                    const icon = lucideIconByName(iconName);
                    return (
                      <button
                        key={iconName}
                        type="button"
                        aria-label={iconName.replaceAll("-", " ")}
                        aria-pressed={avatar.value === iconName}
                        className={cn(
                          "flex size-8 cursor-pointer items-center justify-center rounded-md border border-transparent outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          avatar.value === iconName && "border-border bg-accent",
                        )}
                        onClick={() => onAvatarValueChange(iconName)}
                      >
                        {icon
                          ? createElement(icon, { className: "size-4", "aria-hidden": true })
                          : null}
                      </button>
                    );
                  })}
                </div>
              ) : avatar.kind === "emoji" ? (
                <div
                  className="flex flex-wrap gap-1.5"
                  role="group"
                  aria-label={gt("Avatar emoji")}
                >
                  {AVATAR_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      aria-label={emoji}
                      aria-pressed={avatar.value === emoji}
                      className={cn(
                        "flex size-8 cursor-pointer items-center justify-center rounded-md border border-transparent text-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        avatar.value === emoji && "border-border bg-accent",
                      )}
                      onClick={() => onAvatarValueChange(emoji)}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="max-w-32 space-y-1.5">
                  <Label htmlFor="bot-monogram">{gt("Letters")}</Label>
                  <Input
                    id="bot-monogram"
                    value={avatar.value}
                    autoComplete="off"
                    onChange={(event) => onAvatarValueChange(event.currentTarget.value)}
                  />
                </div>
              )}
            </div>
          </CollapsiblePanel>
        </div>
      </Collapsible>
    </div>
  );
}

export interface BotRoleInstructionsSectionProps {
  readonly isHatchTemplate: boolean;
  readonly rolePrompt: string;
  readonly onRolePromptChange: (value: string) => void;
  readonly compact?: boolean;
}

export function BotRoleInstructionsSection({
  isHatchTemplate,
  rolePrompt,
  onRolePromptChange,
  compact = false,
}: BotRoleInstructionsSectionProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const selectedPresetKey =
    BOT_ROLE_PRESETS.find((preset) => preset.rolePrompt === rolePrompt)?.key ?? "custom";

  if (isHatchTemplate) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-success/40 bg-success/8 p-3.5">
        <FlaskConicalIcon className="mt-0.5 size-4 shrink-0 text-success-foreground" aria-hidden />
        <div className="space-y-1">
          <div className="font-medium text-foreground text-sm">
            <T>Managed Hatch instructions</T>
          </div>
          <p className="text-muted-foreground text-xs leading-relaxed">
            <T>
              Hatch can create bots and comes with two fleet healthchecks that propose changes.
              Hatch sets them up in its first conversation.
            </T>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Label htmlFor="bot-role-prompt">{gt("Role instructions")}</Label>
          <p className="text-muted-foreground text-xs">
            <T>Standing guidance synced to IDENTITY.md and followed in every thread.</T>
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt("Role presets")}>
          {BOT_ROLE_PRESETS.map((preset) => (
            <Button
              key={preset.key}
              type="button"
              size="xs"
              variant={selectedPresetKey === preset.key ? "default" : "outline"}
              onClick={() => onRolePromptChange(preset.rolePrompt)}
            >
              {resolveMessage(preset.label)}
            </Button>
          ))}
        </div>
      </div>
      <Textarea
        id="bot-role-prompt"
        value={rolePrompt}
        rows={compact ? 5 : 9}
        aria-label={gt("Role")}
        onChange={(event) => onRolePromptChange(event.currentTarget.value)}
      />
    </div>
  );
}

export interface BotCapabilitiesSectionProps {
  readonly showFactoryGrant: boolean;
  readonly canCreateBots: boolean;
  readonly onCanCreateBotsChange: (checked: boolean) => void;
  readonly preferredModel: ModelSelection | null;
  readonly onPreferredModelChange: (selection: ModelSelection | null) => void;
  readonly runtimeMode: RuntimeMode | null;
  readonly onRuntimeModeChange: (mode: RuntimeMode | null) => void;
  readonly browserProfileId: string;
  readonly onBrowserProfileIdChange: (profileId: string) => void;
  readonly browserProfiles: readonly BrowserProfile[];
  readonly canCreateBrowserProfile: boolean;
  readonly projects: readonly BotEditorProjectOption[];
  readonly assignedProjectIds: readonly ProjectId[];
  readonly onAssignedProjectIdsChange: (next: readonly ProjectId[]) => void;
  readonly connectedApps: readonly BotEditorConnectedAppOption[];
  readonly connectedAppIds: readonly string[];
  readonly onConnectedAppIdsChange: (next: readonly string[]) => void;
}

export function BotCapabilitiesSection({
  showFactoryGrant,
  canCreateBots,
  onCanCreateBotsChange,
  preferredModel,
  onPreferredModelChange,
  runtimeMode,
  onRuntimeModeChange,
  browserProfileId,
  onBrowserProfileIdChange,
  browserProfiles,
  canCreateBrowserProfile,
  projects,
  assignedProjectIds,
  onAssignedProjectIdsChange,
  connectedApps,
  connectedAppIds,
  onConnectedAppIdsChange,
}: BotCapabilitiesSectionProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const sortedApps = sortConnectedApps(connectedApps);

  const selectRuntimeMode = (value: string | null) => {
    if (value === null) return;
    const matched = BOT_RUNTIME_MODES.find((candidate) => candidate === value);
    onRuntimeModeChange(matched ?? null);
  };

  return (
    <div className="space-y-4">
      {showFactoryGrant ? (
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/70 bg-card/45 p-3 text-sm hover:bg-card/80">
          <Checkbox
            className="mt-0.5"
            checked={canCreateBots}
            onCheckedChange={(checked) => onCanCreateBotsChange(checked === true)}
          />
          <span>
            <span className="block font-medium text-foreground">
              <T>Can create bots</T>
            </span>
            <span className="block text-muted-foreground text-xs">
              <T>Allow this bot to create bots and update the bots it created.</T>
            </span>
          </span>
        </label>
      ) : null}

      <div className="space-y-3.5 rounded-xl border border-border/70 bg-card/40 p-3.5">
        <div className="space-y-1.5">
          <h4 className="font-medium text-foreground text-xs">{gt("Preferred model")}</h4>
          <BotPreferredModelPicker value={preferredModel} onChange={onPreferredModelChange} />
          <p className="text-muted-foreground text-xs">
            {gt(
              "Unset, this bot runs on the default model for bots, set in Settings. A change applies from the bot's next turn.",
            )}
          </p>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="bot-runtime-mode">{gt("Runtime mode")}</Label>
            <Select onValueChange={selectRuntimeMode} value={runtimeMode ?? SYSTEM_VALUE}>
              <SelectTrigger id="bot-runtime-mode">
                <SelectValue>
                  {runtimeMode === null
                    ? gt("Workspace default")
                    : resolveMessage(BOT_RUNTIME_MODE_LABELS[runtimeMode])}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={SYSTEM_VALUE}>{gt("Workspace default")}</SelectItem>
                {BOT_RUNTIME_MODES.map((candidate) => (
                  <SelectItem key={candidate} value={candidate}>
                    {resolveMessage(BOT_RUNTIME_MODE_LABELS[candidate])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <p className="text-muted-foreground text-xs">
              {gt(
                "New threads and routines this bot starts use this mode. Existing routines keep their own.",
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bot-browser-profile-select">{gt("Browser profile")}</Label>
            <Select
              value={browserProfileId}
              onValueChange={(value) =>
                onBrowserProfileIdChange(value ?? DEFAULT_BROWSER_PROFILE_VALUE)
              }
            >
              <SelectTrigger id="bot-browser-profile-select">
                <SelectValue>
                  {browserProfileId === NEW_BROWSER_PROFILE_VALUE
                    ? gt("New profile for this bot")
                    : (browserProfiles.find((profile) => profile.id === browserProfileId)?.name ??
                      gt("No dedicated profile"))}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={DEFAULT_BROWSER_PROFILE_VALUE}>
                  <T>No dedicated profile</T>
                </SelectItem>
                {canCreateBrowserProfile ? (
                  <SelectItem value={NEW_BROWSER_PROFILE_VALUE}>
                    <T>New profile for this bot</T>
                  </SelectItem>
                ) : null}
                {browserProfiles.map((profile) => (
                  <SelectItem key={profile.id} value={profile.id}>
                    {profile.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-medium text-foreground text-sm">
            <T>Assigned projects</T>
          </h4>
          {assignedProjectIds.length > 0 ? (
            <Badge size="sm" variant="secondary">
              {gt("{count} selected", { count: assignedProjectIds.length })}
            </Badge>
          ) : null}
        </div>
        {projects.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/70 px-3 py-2.5 text-muted-foreground text-xs">
            <T>No projects are available yet.</T>
          </p>
        ) : (
          <div className="grid gap-1.5 sm:grid-cols-2">
            {projects.map((project) => {
              const checked = assignedProjectIds.includes(project.id);
              return (
                <label
                  key={project.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-sm transition-colors",
                    checked
                      ? "border-primary/50 bg-primary/8"
                      : "border-border/70 bg-card/40 hover:bg-accent/60",
                  )}
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(nextChecked) =>
                      onAssignedProjectIdsChange(
                        toggleValue(assignedProjectIds, project.id, nextChecked === true),
                      )
                    }
                  />
                  <span className="min-w-0 truncate">{project.title}</span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-medium text-foreground text-sm">
            <T>Connected apps</T>
          </h4>
          {connectedAppIds.length > 0 ? (
            <Badge size="sm" variant="secondary">
              {gt("{count} selected", { count: connectedAppIds.length })}
            </Badge>
          ) : null}
        </div>
        {sortedApps.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/70 px-3 py-2.5 text-muted-foreground text-xs">
            <T>No connected apps are configured on this server yet.</T>
          </p>
        ) : (
          <div className="grid gap-1.5 sm:grid-cols-2">
            {sortedApps.map((app) => {
              const checked = connectedAppIds.includes(app.id);
              return (
                <label
                  key={app.id}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-sm transition-colors",
                    checked
                      ? "border-primary/50 bg-primary/8"
                      : "border-border/70 bg-card/40 hover:bg-accent/60",
                  )}
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={checked}
                    onCheckedChange={(nextChecked) =>
                      onConnectedAppIdsChange(
                        toggleValue(connectedAppIds, app.id, nextChecked === true),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate font-medium">{app.name}</span>
                      {app.status ? (
                        <Badge
                          size="sm"
                          variant={
                            app.status === "connected"
                              ? "success"
                              : app.status === "available"
                                ? "info"
                                : "warning"
                          }
                        >
                          {app.status === "connected" ? (
                            <T>Connected</T>
                          ) : app.status === "available" ? (
                            <T>Available</T>
                          ) : (
                            <T>Needs setup</T>
                          )}
                        </Badge>
                      ) : null}
                    </span>
                    {app.description ? (
                      <span className="mt-0.5 block truncate text-muted-foreground text-xs">
                        {app.description}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
