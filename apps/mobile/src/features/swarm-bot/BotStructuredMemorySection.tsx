// Fork: Structured, pinnable, searchable bot memory UI with selective bulk cleanup,
// non-destructive MEMORY.md import, and raw markdown fallback toggle.
import {
  AGY_BOT_MEMORY_CATEGORIES,
  AGY_BOT_MEMORY_CONTENT_MAX_LENGTH,
  AGY_BOT_MEMORY_TAGS_MAX_COUNT,
  AGY_BOT_MEMORY_TITLE_MAX_LENGTH,
  type AgyBotMemoryBulkCleanupMode,
  type AgyBotMemoryCategory,
  type AgyBotMemoryEntry,
  type BotId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { NativeSwitch } from "../../components/ui/NativeSwitch";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import {
  agyBotsV2Environment,
  useMobileBotMemoryPermissions,
  useMobileBotStructuredMemory,
} from "../../state/swarmBot";
import { useAtomCommand } from "../../state/use-atom-command";
import { SwarmBotButton, SwarmBotChip } from "./SwarmBotButton";
import { settleSwarmBotCommand } from "./swarm-bot-commands";
import {
  BOT_MEMORY_CATEGORY_LABELS,
  BOT_MEMORY_SOURCE_LABELS,
  parseCommaList,
} from "./swarm-bot-logic";
import { useSwarmBotPalette } from "./swarm-bot-palette";

type MemoryViewMode = "structured" | "raw";

interface MemoryEditorDraft {
  readonly id?: string;
  readonly category: AgyBotMemoryCategory;
  readonly title: string;
  readonly content: string;
  readonly tagsText: string;
  readonly pinned: boolean;
}

function emptyEditorDraft(defaultCategory?: AgyBotMemoryCategory): MemoryEditorDraft {
  return {
    category: defaultCategory ?? "learned_fact",
    title: "",
    content: "",
    tagsText: "",
    pinned: false,
  };
}

function editorDraftFromEntry(entry: AgyBotMemoryEntry): MemoryEditorDraft {
  return {
    id: entry.id,
    category: entry.category,
    title: entry.title,
    content: entry.content,
    tagsText: entry.tags.join(", "),
    pinned: entry.pinned,
  };
}

export interface BotStructuredMemorySectionProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly hasV2: boolean;
  readonly renderRawFiles: () => ReactNode;
}

export function BotStructuredMemorySection(props: BotStructuredMemorySectionProps) {
  const gt = useGT();
  const m = useMessages();
  const palette = useSwarmBotPalette();
  const [viewMode, setViewMode] = useState<MemoryViewMode>("structured");
  const [category, setCategory] = useState<AgyBotMemoryCategory | null>(null);
  const [searchText, setSearchText] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [importRequested, setImportRequested] = useState(true);
  const [editorDraft, setEditorDraft] = useState<MemoryEditorDraft | null>(null);
  const [savingEntry, setSavingEntry] = useState(false);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkAction, setBulkAction] = useState<AgyBotMemoryBulkCleanupMode>("archive");
  const [bulkUnpinnedOnly, setBulkUnpinnedOnly] = useState(true);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [runningBulk, setRunningBulk] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const permissions = useMobileBotMemoryPermissions(props.environmentId);
  const upsertMemory = useAtomCommand(agyBotsV2Environment.upsertMemory, {
    reportFailure: false,
  });
  const pinMemory = useAtomCommand(agyBotsV2Environment.pinMemory, {
    reportFailure: false,
  });
  const deleteMemory = useAtomCommand(agyBotsV2Environment.deleteMemory, {
    reportFailure: false,
  });
  const bulkCleanupMemory = useAtomCommand(agyBotsV2Environment.bulkCleanupMemory, {
    reportFailure: false,
  });

  const trimmedSearch = searchText.trim();
  const shouldImportMarkdown =
    importRequested &&
    category === null &&
    trimmedSearch.length === 0 &&
    !pinnedOnly &&
    !includeArchived;

  const memoryQuery = useMobileBotStructuredMemory(
    props.environmentId,
    {
      botId: props.botId,
      ...(category !== null ? { category } : {}),
      ...(trimmedSearch.length > 0 ? { query: trimmedSearch } : {}),
      ...(pinnedOnly ? { pinnedOnly: true } : {}),
      ...(includeArchived ? { includeArchived: true } : {}),
      ...(shouldImportMarkdown ? { importMarkdownIfEmpty: true } : {}),
      limit: 100,
    },
    props.hasV2 && viewMode === "structured",
  );

  if (!props.hasV2) {
    return <>{props.renderRawFiles()}</>;
  }

  const entries = memoryQuery.data?.entries ?? [];
  const importedCount = memoryQuery.data?.importedMarkdownCount ?? 0;

  const saveEditor = async () => {
    if (editorDraft === null || savingEntry || !permissions.canUpsert) return;
    const title = editorDraft.title.trim();
    const content = editorDraft.content.trim();
    if (title.length === 0 || content.length === 0) return;
    setSavingEntry(true);
    const saved = await settleSwarmBotCommand(
      upsertMemory({
        environmentId: props.environmentId,
        input: {
          ...(editorDraft.id !== undefined ? { id: editorDraft.id } : {}),
          botId: props.botId,
          category: editorDraft.category,
          title,
          content,
          pinned: editorDraft.pinned,
          tags: parseCommaList(editorDraft.tagsText, AGY_BOT_MEMORY_TAGS_MAX_COUNT),
          source: "user",
        },
      }),
      gt`Could not save memory entry`,
    );
    setSavingEntry(false);
    if (saved !== null) {
      setEditorDraft(null);
      setNotice(saved.created ? gt`Memory entry added.` : gt`Memory entry updated.`);
    }
  };

  const togglePin = async (entry: AgyBotMemoryEntry) => {
    if (!permissions.canPin || busyEntryId !== null) return;
    setBusyEntryId(entry.id);
    await settleSwarmBotCommand(
      pinMemory({
        environmentId: props.environmentId,
        input: {
          botId: props.botId,
          id: entry.id,
          pinned: !entry.pinned,
        },
      }),
      gt`Could not update pin state`,
    );
    setBusyEntryId(null);
  };

  const confirmDeleteEntry = (entry: AgyBotMemoryEntry) => {
    if (!permissions.canDelete || busyEntryId !== null) return;
    const hardDelete = entry.archivedAt !== null;
    Dialog.confirm({
      title: hardDelete
        ? gt`Delete "${{ title: entry.title }}" permanently?`
        : gt`Archive "${{ title: entry.title }}"?`,
      message: hardDelete
        ? gt`This memory entry will be permanently removed.`
        : gt`Archived memories leave the active prompt and can be restored anytime.`,
      confirmText: hardDelete ? gt`Delete permanently` : gt`Archive`,
      destructive: hardDelete,
      onConfirm: () => {
        setBusyEntryId(entry.id);
        void settleSwarmBotCommand(
          deleteMemory({
            environmentId: props.environmentId,
            input: { botId: props.botId, id: entry.id, hardDelete },
          }),
          gt`Could not remove memory entry`,
        ).finally(() => setBusyEntryId(null));
      },
    });
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const triggerBulkCleanup = () => {
    if (!permissions.canBulkCleanup || runningBulk) return;
    const ids = [...selectedIds];
    const scopeLabel =
      ids.length > 0
        ? gt`${plural({ count: ids.length }, { one: part`${{ count: ids.length }} selected entry`, other: part`${{ count: ids.length }} selected entries` })}`
        : category !== null
          ? m(BOT_MEMORY_CATEGORY_LABELS[category])
          : gt`all matching entries`;
    const actionTitle =
      bulkAction === "delete"
        ? gt`Delete ${{ scope: scopeLabel }} permanently?`
        : bulkAction === "restore"
          ? gt`Restore ${{ scope: scopeLabel }}?`
          : gt`Archive ${{ scope: scopeLabel }}?`;
    const actionMessage = bulkUnpinnedOnly
      ? gt`Pinned rules are protected and will not be touched.`
      : gt`Pinned rules are included in this bulk action.`;

    Dialog.confirm({
      title: actionTitle,
      message: actionMessage,
      confirmText:
        bulkAction === "delete"
          ? gt`Delete permanently`
          : bulkAction === "restore"
            ? gt`Restore`
            : gt`Archive`,
      destructive: bulkAction === "delete",
      onConfirm: () => {
        setRunningBulk(true);
        void settleSwarmBotCommand(
          bulkCleanupMemory({
            environmentId: props.environmentId,
            input: {
              botId: props.botId,
              mode: bulkAction,
              ...(ids.length > 0 ? { ids } : category !== null ? { category } : {}),
              unpinnedOnly: bulkUnpinnedOnly,
            },
          }),
          gt`Could not run bulk cleanup`,
        ).then((result) => {
          setRunningBulk(false);
          if (result !== null) {
            setSelectedIds(new Set());
            setBulkMode(false);
            setNotice(
              gt`${plural({ count: result.affectedCount }, { one: part`Updated ${{ count: result.affectedCount }} memory entry.`, other: part`Updated ${{ count: result.affectedCount }} memory entries.` })}`,
            );
          }
        });
      },
    });
  };

  const runManualImport = () => {
    setCategory(null);
    setSearchText("");
    setPinnedOnly(false);
    setIncludeArchived(false);
    setImportRequested(true);
    memoryQuery.refresh();
  };

  return (
    <View style={{ gap: 12 }}>
      <SegmentedControl
        options={[
          { value: "structured", label: gt({ context: "bot memory view mode" })`Structured` },
          { value: "raw", label: gt({ context: "bot memory view mode" })`Raw files` },
        ]}
        selected={viewMode}
        onSelect={setViewMode}
        size="compact"
      />

      {viewMode === "raw" ? (
        props.renderRawFiles()
      ) : (
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <SwarmBotChip
              role="tab"
              label={gt({ context: "all memory categories" })`All`}
              selected={category === null}
              onPress={() => setCategory(null)}
            />
            {AGY_BOT_MEMORY_CATEGORIES.map((cat) => (
              <SwarmBotChip
                key={cat}
                role="tab"
                label={m(BOT_MEMORY_CATEGORY_LABELS[cat])}
                selected={category === cat}
                onPress={() => setCategory(cat)}
              />
            ))}
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View className="min-w-0 flex-1">
              <TextInput
                value={searchText}
                onChangeText={setSearchText}
                placeholder={gt`Search structured memory…`}
                accessibilityLabel={gt`Search structured memory`}
              />
            </View>
            {searchText.length > 0 ? (
              <SmallPill label={gt`Clear`} onPress={() => setSearchText("")} />
            ) : null}
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <SwarmBotChip
              role="checkbox"
              label={gt`Pinned only`}
              selected={pinnedOnly}
              onPress={() => setPinnedOnly((current) => !current)}
            />
            <SwarmBotChip
              role="checkbox"
              label={gt`Show archived`}
              selected={includeArchived}
              onPress={() => setIncludeArchived((current) => !current)}
            />
            {permissions.canBulkCleanup ? (
              <SwarmBotChip
                role="checkbox"
                label={gt`Bulk cleanup`}
                selected={bulkMode}
                onPress={() => {
                  setBulkMode((current) => !current);
                  setSelectedIds(new Set());
                }}
              />
            ) : null}
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {permissions.canUpsert ? (
              <SmallPill
                label={editorDraft !== null ? gt`Close editor` : gt`Add memory`}
                tone="honey"
                onPress={() =>
                  setEditorDraft((current) =>
                    current !== null ? null : emptyEditorDraft(category ?? undefined),
                  )
                }
              />
            ) : null}
            {permissions.canUpsert ? (
              <SmallPill label={gt`Import MEMORY.md`} onPress={runManualImport} />
            ) : null}
          </View>

          {importedCount > 0 ? (
            <View
              style={{
                padding: 10,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: palette.wax,
                backgroundColor: palette.cell,
              }}
            >
              <Text className="text-xs" style={{ color: palette.honeyInk }}>
                {gt`${plural({ count: importedCount }, { one: part`Imported ${{ count: importedCount }} note from MEMORY.md without modifying the file.`, other: part`Imported ${{ count: importedCount }} notes from MEMORY.md without modifying the file.` })}`}
              </Text>
            </View>
          ) : null}

          {notice ? (
            <Text className="text-xs" style={{ color: palette.honeyInk }}>
              {notice}
            </Text>
          ) : null}

          {editorDraft !== null ? (
            <View
              style={{
                gap: 10,
                padding: 14,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: palette.honey,
                backgroundColor: palette.cell,
              }}
            >
              <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                {editorDraft.id !== undefined ? gt`Edit memory entry` : gt`New memory entry`}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {AGY_BOT_MEMORY_CATEGORIES.map((cat) => (
                  <SwarmBotChip
                    key={cat}
                    label={m(BOT_MEMORY_CATEGORY_LABELS[cat])}
                    selected={editorDraft.category === cat}
                    onPress={() => setEditorDraft({ ...editorDraft, category: cat })}
                  />
                ))}
              </View>
              <TextInput
                value={editorDraft.title}
                onChangeText={(title) => setEditorDraft({ ...editorDraft, title })}
                maxLength={AGY_BOT_MEMORY_TITLE_MAX_LENGTH}
                placeholder={gt`Short title (e.g. Never force-push main)`}
                accessibilityLabel={gt`Memory title`}
              />
              <TextInput
                value={editorDraft.content}
                onChangeText={(content) => setEditorDraft({ ...editorDraft, content })}
                maxLength={AGY_BOT_MEMORY_CONTENT_MAX_LENGTH}
                multiline
                textAlignVertical="top"
                style={{ minHeight: 96 }}
                placeholder={gt`What should the bot remember?`}
                accessibilityLabel={gt`Memory content`}
              />
              <TextInput
                value={editorDraft.tagsText}
                onChangeText={(tagsText) => setEditorDraft({ ...editorDraft, tagsText })}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={gt`Tags, comma-separated (optional)`}
                accessibilityLabel={gt`Memory tags`}
              />
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
                    {gt`Pin rule`}
                  </Text>
                  <Text className="text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Pinned entries are always injected first and never auto-evicted.`}
                  </Text>
                </View>
                <NativeSwitch
                  accessibilityLabel={gt`Pin memory entry`}
                  value={editorDraft.pinned}
                  onValueChange={(pinned) => setEditorDraft({ ...editorDraft, pinned })}
                />
              </View>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <SwarmBotButton
                  flex
                  label={gt`Save memory`}
                  disabled={
                    editorDraft.title.trim().length === 0 || editorDraft.content.trim().length === 0
                  }
                  loading={savingEntry}
                  onPress={() => void saveEditor()}
                />
                <SwarmBotButton
                  tone="quiet"
                  label={gt`Cancel`}
                  onPress={() => setEditorDraft(null)}
                />
              </View>
            </View>
          ) : null}

          {bulkMode && permissions.canBulkCleanup ? (
            <View
              style={{
                gap: 10,
                padding: 14,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: palette.wax,
                backgroundColor: palette.cell,
              }}
            >
              <Text className="font-t3-bold text-sm" style={{ color: palette.ink }}>
                {gt`Selective bulk cleanup`}
              </Text>
              <Text className="text-xs" style={{ color: palette.inkMuted }}>
                {selectedIds.size > 0
                  ? gt`${plural({ count: selectedIds.size }, { one: part`${{ count: selectedIds.size }} entry selected`, other: part`${{ count: selectedIds.size }} entries selected` })}`
                  : category !== null
                    ? gt`Tap entries below to pick specific notes, or run on all entries in ${{ category: m(BOT_MEMORY_CATEGORY_LABELS[category]) }}.`
                    : gt`Tap entries below to pick specific notes, or run across all active entries.`}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <SwarmBotChip
                  label={gt`Archive`}
                  selected={bulkAction === "archive"}
                  onPress={() => setBulkAction("archive")}
                />
                <SwarmBotChip
                  label={gt`Delete permanently`}
                  selected={bulkAction === "delete"}
                  onPress={() => setBulkAction("delete")}
                />
                {includeArchived ? (
                  <SwarmBotChip
                    label={gt`Restore`}
                    selected={bulkAction === "restore"}
                    onPress={() => setBulkAction("restore")}
                  />
                ) : null}
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-sm" style={{ color: palette.ink }}>
                    {gt`Protect pinned rules`}
                  </Text>
                  <Text className="text-xs" style={{ color: palette.inkMuted }}>
                    {gt`Keep pinned entries untouched during cleanup.`}
                  </Text>
                </View>
                <NativeSwitch
                  accessibilityLabel={gt`Protect pinned rules`}
                  value={bulkUnpinnedOnly}
                  onValueChange={setBulkUnpinnedOnly}
                />
              </View>
              <SwarmBotButton
                tone={bulkAction === "delete" ? "danger" : "honey"}
                label={
                  bulkAction === "delete"
                    ? gt`Run permanent delete`
                    : bulkAction === "restore"
                      ? gt`Restore matching entries`
                      : gt`Archive matching entries`
                }
                loading={runningBulk}
                onPress={triggerBulkCleanup}
              />
            </View>
          ) : null}

          {memoryQuery.error ? (
            <Text className="text-sm" style={{ color: palette.nectar }}>
              {memoryQuery.error}
            </Text>
          ) : null}

          {memoryQuery.isPending && entries.length === 0 ? (
            <Text className="py-4 text-center text-sm" style={{ color: palette.inkMuted }}>
              {gt`Loading memory…`}
            </Text>
          ) : null}

          {memoryQuery.isSuccess && entries.length === 0 ? (
            <Text className="py-4 text-center text-sm" style={{ color: palette.inkMuted }}>
              {trimmedSearch.length > 0 || pinnedOnly || category !== null
                ? gt`No structured memories match these filters.`
                : gt`No structured memories yet. Add a rule or import from MEMORY.md.`}
            </Text>
          ) : null}

          {entries.map((entry) => {
            const isSelected = selectedIds.has(entry.id);
            const busy = busyEntryId === entry.id;
            return (
              <View
                key={entry.id}
                style={{
                  gap: 8,
                  padding: 12,
                  borderRadius: 14,
                  borderWidth: isSelected ? 2 : 1,
                  borderColor: isSelected
                    ? palette.honey
                    : entry.pinned
                      ? palette.honeyInk
                      : palette.wax,
                  backgroundColor: palette.cell,
                  opacity: entry.archivedAt !== null ? 0.65 : 1,
                }}
              >
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}
                >
                  <Text
                    className="min-w-0 flex-1 font-t3-bold text-sm"
                    style={{ color: palette.ink }}
                    numberOfLines={2}
                  >
                    {entry.title}
                  </Text>
                  <Text className="text-xs" style={{ color: palette.inkMuted }}>
                    <RelativeTime timestamp={entry.updatedAt} />
                  </Text>
                </View>

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {entry.pinned ? <MetaTag label={gt`Pinned`} color={palette.honeyInk} /> : null}
                  <MetaTag
                    label={m(BOT_MEMORY_CATEGORY_LABELS[entry.category])}
                    color={palette.wing}
                  />
                  <MetaTag
                    label={m(BOT_MEMORY_SOURCE_LABELS[entry.source])}
                    color={palette.inkMuted}
                  />
                  {entry.archivedAt !== null ? (
                    <MetaTag label={gt`Archived`} color={palette.nectar} />
                  ) : null}
                </View>

                <Text className="text-sm leading-normal" style={{ color: palette.ink }}>
                  {entry.content}
                </Text>

                {entry.tags.length > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                    {entry.tags.map((tag) => (
                      <Text key={tag} className="text-xs" style={{ color: palette.inkMuted }}>
                        #{tag}
                      </Text>
                    ))}
                  </View>
                ) : null}

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                  {bulkMode && permissions.canBulkCleanup ? (
                    <SmallPill
                      label={isSelected ? gt`Selected` : gt`Select`}
                      tone={isSelected ? "honey" : "default"}
                      onPress={() => toggleSelectId(entry.id)}
                    />
                  ) : null}
                  {permissions.canPin && entry.archivedAt === null ? (
                    <SmallPill
                      label={entry.pinned ? gt`Unpin` : gt`Pin`}
                      disabled={busy}
                      onPress={() => void togglePin(entry)}
                    />
                  ) : null}
                  {permissions.canUpsert && entry.archivedAt === null ? (
                    <SmallPill
                      label={gt`Edit`}
                      disabled={busy}
                      onPress={() => setEditorDraft(editorDraftFromEntry(entry))}
                    />
                  ) : null}
                  {permissions.canDelete ? (
                    <SmallPill
                      label={entry.archivedAt !== null ? gt`Delete` : gt`Archive`}
                      tone="danger"
                      disabled={busy}
                      onPress={() => confirmDeleteEntry(entry)}
                    />
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

function MetaTag(props: { readonly label: string; readonly color: string }) {
  const palette = useSwarmBotPalette();
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: palette.wax,
        backgroundColor: palette.ground,
      }}
    >
      <Text className="font-t3-medium text-xs" style={{ color: props.color }}>
        {props.label}
      </Text>
    </View>
  );
}

function SmallPill(props: {
  readonly label: string;
  readonly tone?: "default" | "honey" | "danger";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const palette = useSwarmBotPalette();
  const isHoney = props.tone === "honey";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: Boolean(props.disabled) }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        borderWidth: isHoney ? 0 : 1,
        borderColor: palette.wax,
        backgroundColor: isHoney ? palette.honey : pressed ? palette.cellPressed : palette.ground,
        opacity: props.disabled ? 0.45 : 1,
      })}
    >
      <Text
        className="font-t3-medium text-xs"
        style={{
          color: isHoney ? palette.onHoney : props.tone === "danger" ? palette.nectar : palette.ink,
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
