import type {
  AgyBotMemoryCategory,
  AgyBotMemoryEntry,
  BotId,
  EnvironmentId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../../i18n/messages.ts";
import {
  extractAgyCommandError,
  useBotMemoryFile,
  useBotMemoryFiles,
  useBotMemoryPermissions,
  useBotStructuredMemory,
  useBulkCleanupBotMemory,
  useDeleteBotMemory,
  useDeleteBotMemoryFile,
  useHasAgyBotsV2Capability,
  usePinBotMemory,
  useUpsertBotMemory,
  useWriteBotMemoryFile,
} from "../../../state/agyBots.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { Button } from "../../../ui/Button.tsx";
import { SegmentedControl } from "../../../ui/SegmentedControl.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { confirmAlert } from "../../../ui/uikit.ts";
import {
  BOT_MEMORY_CATEGORIES_LIST,
  BOT_MEMORY_CATEGORY_LABELS,
  formatRelativeTimestamp,
} from "./bots.logic.ts";
import {
  ActionChip,
  InlineBanner,
  InlineField,
  SectionCard,
  StatusPill,
  SwitchRow,
} from "./NitroBotsUi.tsx";

export interface NitroBotMemorySectionProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}

export function NitroBotMemorySection(props: NitroBotMemorySectionProps) {
  const m = useMessages();
  const theme = useTheme();
  const hasV2 = useHasAgyBotsV2Capability(props.environmentId);
  const [viewMode, setViewMode] = useState<"structured" | "files">(hasV2 ? "structured" : "files");

  // Structured memory state
  const [categoryFilter, setCategoryFilter] = useState<AgyBotMemoryCategory | "all">("all");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingEntry, setEditingEntry] = useState<AgyBotMemoryEntry | null>(null);
  const [creatingMemory, setCreatingMemory] = useState(false);
  const [memCategory, setMemCategory] = useState<AgyBotMemoryCategory>("learned_fact");
  const [memTitle, setMemTitle] = useState("");
  const [memContent, setMemContent] = useState("");
  const [memTags, setMemTags] = useState("");
  const [memPinned, setMemPinned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  // Raw R3 memory files state
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [creatingFile, setCreatingFile] = useState(false);
  const [filePathDraft, setFilePathDraft] = useState("");
  const [fileContentDraft, setFileContentDraft] = useState("");
  const [hydratedFileSha, setHydratedFileSha] = useState<string | null>(null);

  const structuredQuery = useBotStructuredMemory(
    props.environmentId,
    {
      botId: props.botId,
      ...(categoryFilter === "all" ? {} : { category: categoryFilter }),
      ...(searchQuery.trim().length > 0 ? { query: searchQuery.trim() } : {}),
      ...(pinnedOnly ? { pinnedOnly: true } : {}),
      importMarkdownIfEmpty: true,
    },
    hasV2 && viewMode === "structured",
  );
  const permissions = useBotMemoryPermissions(props.environmentId);
  const upsertMemory = useUpsertBotMemory(props.environmentId);
  const pinMemory = usePinBotMemory(props.environmentId);
  const deleteMemory = useDeleteBotMemory(props.environmentId);
  const bulkCleanup = useBulkCleanupBotMemory(props.environmentId);

  const memoryFilesQuery = useBotMemoryFiles(
    props.environmentId,
    props.botId,
    viewMode === "files",
  );
  const memoryFileQuery = useBotMemoryFile(
    props.environmentId,
    props.botId,
    creatingFile ? null : selectedFilePath,
    viewMode === "files" && !creatingFile && selectedFilePath !== null,
  );
  const writeMemoryFile = useWriteBotMemoryFile(props.environmentId);
  const deleteMemoryFile = useDeleteBotMemoryFile(props.environmentId);

  const loadedFile = memoryFileQuery.data?.file ?? null;
  if (
    !creatingFile &&
    selectedFilePath !== null &&
    loadedFile !== null &&
    hydratedFileSha !== `${loadedFile.relativePath}:${loadedFile.sha256}`
  ) {
    setHydratedFileSha(`${loadedFile.relativePath}:${loadedFile.sha256}`);
    setFilePathDraft(loadedFile.relativePath);
    setFileContentDraft(loadedFile.content);
  }

  const openMemoryEditor = (entry: AgyBotMemoryEntry | null) => {
    setBanner(null);
    if (entry === null) {
      setEditingEntry(null);
      setCreatingMemory(true);
      setMemCategory(categoryFilter === "all" ? "learned_fact" : categoryFilter);
      setMemTitle("");
      setMemContent("");
      setMemTags("");
      setMemPinned(false);
    } else {
      setEditingEntry(entry);
      setCreatingMemory(true);
      setMemCategory(entry.category);
      setMemTitle(entry.title);
      setMemContent(entry.content);
      setMemTags(entry.tags.join(", "));
      setMemPinned(entry.pinned);
    }
  };

  const handleSaveMemory = async () => {
    const title = memTitle.trim();
    const content = memContent.trim();
    if (!upsertMemory.allowed || busy || title.length === 0 || content.length === 0) {
      setBanner(m(msg("Title and content are required.")));
      return;
    }
    const tags = memTags
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    setBusy(true);
    setBanner(null);
    const result = await upsertMemory.run({
      ...(editingEntry !== null ? { id: editingEntry.id } : {}),
      botId: props.botId,
      category: memCategory,
      title,
      content,
      pinned: memPinned,
      tags,
    });
    setBusy(false);
    const error = extractAgyCommandError(result);
    if (error !== null) {
      setBanner(error);
      return;
    }
    setCreatingMemory(false);
    setEditingEntry(null);
  };

  const handleTogglePin = async (entry: AgyBotMemoryEntry) => {
    if (!pinMemory.allowed || busy) return;
    setBusy(true);
    const result = await pinMemory.run({
      botId: props.botId,
      id: entry.id,
      pinned: !entry.pinned,
    });
    setBusy(false);
    const error = extractAgyCommandError(result);
    if (error !== null) setBanner(error);
  };

  const handleDeleteMemory = async (entry: AgyBotMemoryEntry) => {
    if (!deleteMemory.allowed || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete memory "${{ title: entry.title }}"?`),
      message: m(msg("This removes the entry from the bot's structured memory.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteMemory.run({ botId: props.botId, id: entry.id, hardDelete: false });
    setBusy(false);
    const error = extractAgyCommandError(result);
    if (error !== null) setBanner(error);
  };

  const handleBulkCleanup = async () => {
    if (!bulkCleanup.allowed || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg("Archive unpinned memories?")),
      message: m(
        msg(
          "Pinned memories are preserved. Unpinned memories in the current filter will be archived.",
        ),
      ),
      confirmTitle: m(msg("Archive unpinned")),
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await bulkCleanup.run({
      botId: props.botId,
      mode: "archive",
      ...(categoryFilter === "all" ? {} : { category: categoryFilter }),
      unpinnedOnly: true,
    });
    setBusy(false);
    const error = extractAgyCommandError(result);
    if (error !== null) setBanner(error);
  };

  const handleSaveRawFile = async () => {
    const relativePath = filePathDraft.trim();
    if (!writeMemoryFile.allowed || busy || relativePath.length === 0) {
      setBanner(m(msg("File path is required.")));
      return;
    }
    setBusy(true);
    setBanner(null);
    const result = await writeMemoryFile.run({
      botId: props.botId,
      relativePath,
      content: fileContentDraft,
      expectedSha256: !creatingFile ? (loadedFile?.sha256 ?? null) : null,
    });
    setBusy(false);
    const error = extractAgyCommandError(result);
    if (error !== null) {
      setBanner(error);
      return;
    }
    setCreatingFile(false);
    setSelectedFilePath(relativePath);
  };

  const handleDeleteRawFile = async (relativePath: string, sha256?: string) => {
    if (!deleteMemoryFile.allowed || busy) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete ${{ path: relativePath }}?`),
      message: m(msg("This memory file will be removed from the bot workspace.")),
      confirmTitle: m(msg("Delete file")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const result = await deleteMemoryFile.run({
      botId: props.botId,
      relativePath,
      ...(sha256 ? { expectedSha256: sha256 } : {}),
    });
    setBusy(false);
    const error = extractAgyCommandError(result);
    if (error !== null) {
      setBanner(error);
      return;
    }
    if (selectedFilePath === relativePath) {
      setSelectedFilePath(null);
      setHydratedFileSha(null);
    }
  };

  const entries = structuredQuery.data?.entries ?? [];
  const files = memoryFilesQuery.data?.files ?? [];

  return (
    <View layout={{ gap: 12 }}>
      {hasV2 ? (
        <SegmentedControl
          compact
          options={[
            { value: "structured", label: m(msg("Structured Memory")) },
            { value: "files", label: m(msg("Markdown Files")) },
          ]}
          selected={viewMode}
          onSelect={setViewMode}
        />
      ) : null}

      {banner ? <InlineBanner tone="danger" message={banner} /> : null}

      {viewMode === "structured" && hasV2 ? (
        <>
          <SectionCard
            title={m(msg("Structured Memory"))}
            subtitle={m(msg`${{ count: structuredQuery.data?.total ?? entries.length }} entries`)}
            trailing={
              <ActionChip
                label={m(msg("Add"))}
                icon="plus"
                tone="primary"
                disabled={!permissions.canUpsert}
                onPress={() => openMemoryEditor(null)}
              />
            }
          >
            <InlineField
              label={m(msg("Search memories"))}
              defaultValue={searchQuery}
              placeholder={m(msg("Filter by keyword, tag, or decision..."))}
              onChange={setSearchQuery}
            />
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <ActionChip
                label={m(msg("All"))}
                selected={categoryFilter === "all"}
                onPress={() => setCategoryFilter("all")}
              />
              {BOT_MEMORY_CATEGORIES_LIST.map((category) => (
                <ActionChip
                  key={category}
                  label={m(BOT_MEMORY_CATEGORY_LABELS[category])}
                  selected={categoryFilter === category}
                  onPress={() => setCategoryFilter(category)}
                />
              ))}
            </View>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <ActionChip
                label={m(msg("Pinned only"))}
                icon="pin"
                selected={pinnedOnly}
                onPress={() => setPinnedOnly((current) => !current)}
              />
              <ActionChip
                label={m(msg("Cleanup unpinned"))}
                icon="archivebox"
                disabled={busy || !permissions.canBulkCleanup || entries.length === 0}
                onPress={() => void handleBulkCleanup()}
              />
            </View>
          </SectionCard>

          {creatingMemory ? (
            <SectionCard
              title={editingEntry !== null ? m(msg("Edit memory")) : m(msg("New memory"))}
            >
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {BOT_MEMORY_CATEGORIES_LIST.map((category) => (
                  <ActionChip
                    key={category}
                    label={m(BOT_MEMORY_CATEGORY_LABELS[category])}
                    selected={memCategory === category}
                    onPress={() => setMemCategory(category)}
                  />
                ))}
              </View>
              <InlineField
                label={m(msg("Title"))}
                valueKey={`mem-title:${editingEntry?.id ?? "new"}`}
                defaultValue={memTitle}
                placeholder={m(msg("Short rule or fact title"))}
                onChange={setMemTitle}
              />
              <InlineField
                label={m(msg("Content"))}
                valueKey={`mem-content:${editingEntry?.id ?? "new"}`}
                defaultValue={memContent}
                placeholder={m(msg("Details the bot should remember"))}
                multiline
                onChange={setMemContent}
              />
              <InlineField
                label={m(msg("Tags (comma separated)"))}
                valueKey={`mem-tags:${editingEntry?.id ?? "new"}`}
                defaultValue={memTags}
                placeholder={m(msg("release, security, api"))}
                onChange={setMemTags}
              />
              <SwitchRow
                title={m(msg("Pin to system context"))}
                description={m(
                  msg("Pinned memories are always prioritized and skipped by cleanup."),
                )}
                value={memPinned}
                onChange={setMemPinned}
              />
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  label={busy ? m(msg("Saving...")) : m(msg("Save memory"))}
                  tone="primary"
                  compact
                  disabled={busy || !permissions.canUpsert}
                  onPress={() => void handleSaveMemory()}
                />
                <Button
                  label={m(msg("Cancel"))}
                  tone="secondary"
                  compact
                  onPress={() => {
                    setCreatingMemory(false);
                    setEditingEntry(null);
                  }}
                />
              </View>
            </SectionCard>
          ) : null}

          {structuredQuery.isPending && entries.length === 0 ? (
            <View layout={{ alignItems: "center", paddingTop: 16, paddingBottom: 16 }}>
              <ActivityIndicator />
            </View>
          ) : entries.length === 0 ? (
            <SectionCard>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No structured memories match this filter yet."))}
              </Text>
            </SectionCard>
          ) : (
            entries.map((entry) => (
              <SectionCard
                key={entry.id}
                title={entry.title}
                subtitle={`${m(BOT_MEMORY_CATEGORY_LABELS[entry.category])} · ${formatRelativeTimestamp(entry.updatedAt)}`}
                trailing={
                  entry.pinned ? (
                    <StatusPill label={m(msg("Pinned"))} icon="pin" tone="warning" />
                  ) : undefined
                }
              >
                <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                  {entry.content}
                </Text>
                {entry.tags.length > 0 ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {entry.tags.map((tag) => (
                      <StatusPill key={tag} label={`#${tag}`} />
                    ))}
                  </View>
                ) : null}
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <ActionChip
                    label={entry.pinned ? m(msg("Unpin")) : m(msg("Pin"))}
                    icon={entry.pinned ? "pin.slash" : "pin"}
                    disabled={busy || !permissions.canPin}
                    onPress={() => void handleTogglePin(entry)}
                  />
                  <ActionChip
                    label={m(msg("Edit"))}
                    icon="pencil"
                    disabled={busy || !permissions.canUpsert}
                    onPress={() => openMemoryEditor(entry)}
                  />
                  <ActionChip
                    label={m(msg("Delete"))}
                    icon="trash"
                    tone="danger"
                    disabled={busy || !permissions.canDelete}
                    onPress={() => void handleDeleteMemory(entry)}
                  />
                </View>
              </SectionCard>
            ))
          )}
        </>
      ) : (
        <>
          <SectionCard
            title={m(msg("Memory markdown files"))}
            subtitle={m(msg`${{ count: files.length }} files in bot workspace`)}
            trailing={
              <ActionChip
                label={m(msg("New file"))}
                icon="plus"
                tone="primary"
                disabled={!writeMemoryFile.allowed}
                onPress={() => {
                  setCreatingFile(true);
                  setSelectedFilePath(null);
                  setFilePathDraft("topics/notes.md");
                  setFileContentDraft("");
                }}
              />
            }
          >
            {memoryFilesQuery.isPending && files.length === 0 ? (
              <ActivityIndicator />
            ) : files.length === 0 ? (
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No markdown memory files yet."))}
              </Text>
            ) : (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {files.map((file) => (
                  <ActionChip
                    key={file.relativePath}
                    label={file.relativePath}
                    icon="doc.text"
                    selected={!creatingFile && selectedFilePath === file.relativePath}
                    onPress={() => {
                      setCreatingFile(false);
                      setSelectedFilePath(file.relativePath);
                      setHydratedFileSha(null);
                    }}
                  />
                ))}
              </View>
            )}
          </SectionCard>

          {creatingFile || selectedFilePath !== null ? (
            <SectionCard
              title={creatingFile ? m(msg("Create memory file")) : (selectedFilePath ?? "")}
            >
              <InlineField
                label={m(msg("Relative path"))}
                valueKey={`raw-path:${creatingFile ? "new" : (selectedFilePath ?? "")}`}
                defaultValue={filePathDraft}
                placeholder="topics/guide.md"
                disabled={!creatingFile}
                onChange={setFilePathDraft}
              />
              <InlineField
                label={m(msg("Markdown content"))}
                valueKey={`raw-content:${creatingFile ? "new" : (hydratedFileSha ?? "loading")}`}
                defaultValue={fileContentDraft}
                placeholder={m(msg("# Notes"))}
                multiline
                onChange={setFileContentDraft}
              />
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  label={busy ? m(msg("Saving...")) : m(msg("Save file"))}
                  tone="primary"
                  compact
                  disabled={busy || !writeMemoryFile.allowed}
                  onPress={() => void handleSaveRawFile()}
                />
                {!creatingFile && selectedFilePath !== null ? (
                  <ActionChip
                    label={m(msg("Delete file"))}
                    icon="trash"
                    tone="danger"
                    disabled={busy || !deleteMemoryFile.allowed}
                    onPress={() => void handleDeleteRawFile(selectedFilePath, loadedFile?.sha256)}
                  />
                ) : null}
                <Button
                  label={m(msg("Close"))}
                  tone="secondary"
                  compact
                  onPress={() => {
                    setCreatingFile(false);
                    setSelectedFilePath(null);
                  }}
                />
              </View>
            </SectionCard>
          ) : null}
        </>
      )}
    </View>
  );
}
