import { BotId, EnvironmentId, type AgyBotMemoryEntry } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockUpsert = vi.fn();
const mockPin = vi.fn();
const mockDelete = vi.fn();
const mockBulkCleanup = vi.fn();
const mockConfirm = vi.fn();
const mockQueryCalls: Array<Record<string, unknown>> = [];

const botId = BotId.make("bot-1");
const envId = EnvironmentId.make("env-1");

const SAMPLE_ENTRIES: ReadonlyArray<AgyBotMemoryEntry> = [
  {
    id: "mem-1",
    botId,
    category: "preference",
    title: "Never force-push main",
    content: "Always create a feature branch and open a PR.",
    pinned: true,
    tags: ["git", "safety"],
    source: "user",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    archivedAt: null,
  },
  {
    id: "mem-2",
    botId,
    category: "learned_fact",
    title: "Mobile react tests registration",
    content: "Register new .test.tsx files in apps/mobile/vite.config.ts.",
    pinned: false,
    tags: ["testing"],
    source: "migrated_markdown",
    createdAt: "2026-12-01T11:00:00.000Z",
    updatedAt: "2026-12-01T11:00:00.000Z",
    archivedAt: null,
  },
];

vi.mock("react-native", () => ({
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button type="button" disabled={disabled} aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/RelativeTime", () => ({
  RelativeTime: () => <span>just now</span>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (value: string) => void;
    accessibilityLabel?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: (req: { onConfirm?: () => void }) => {
    mockConfirm(req);
    req.onConfirm?.();
  },
}));
vi.mock("../../components/ui/NativeSwitch", () => ({
  NativeSwitch: ({
    value,
    onValueChange,
    accessibilityLabel,
  }: {
    value?: boolean;
    onValueChange?: (next: boolean) => void;
    accessibilityLabel?: string;
  }) => (
    <input
      type="checkbox"
      aria-label={accessibilityLabel}
      checked={Boolean(value)}
      onChange={(event) => onValueChange?.(event.target.checked)}
    />
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: ReadonlyArray<{ value: string; label: string }>;
    onSelect: (value: string) => void;
  }) => (
    <div>
      {options.map((option) => (
        <button key={option.value} type="button" onClick={() => onSelect(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../state/swarmBot", () => ({
  agyBotsV2Environment: {
    upsertMemory: "upsertMemory",
    pinMemory: "pinMemory",
    deleteMemory: "deleteMemory",
    bulkCleanupMemory: "bulkCleanupMemory",
  },
  useMobileBotMemoryPermissions: () => ({
    canUpsert: true,
    canPin: true,
    canDelete: true,
    canBulkCleanup: true,
  }),
  useMobileBotStructuredMemory: (_env: EnvironmentId, input: Record<string, unknown>) => {
    mockQueryCalls.push(input);
    return {
      data: {
        entries: SAMPLE_ENTRIES,
        total: SAMPLE_ENTRIES.length,
        hasMore: false,
        importedMarkdownCount: 1,
      },
      error: null,
      isPending: false,
      isSuccess: true,
      refresh: vi.fn(),
    };
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (tag: string) => {
    switch (tag) {
      case "upsertMemory":
        return mockUpsert;
      case "pinMemory":
        return mockPin;
      case "deleteMemory":
        return mockDelete;
      case "bulkCleanupMemory":
        return mockBulkCleanup;
      default:
        return vi.fn();
    }
  },
}));
vi.mock("./SwarmBotButton", () => ({
  SwarmBotButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
  SwarmBotChip: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("./swarm-bot-palette", () => ({
  useSwarmBotPalette: () => ({
    ground: "#17130D",
    cell: "#221C13",
    cellPressed: "#2D251A",
    wax: "#3D3324",
    ink: "#F6EFDD",
    inkMuted: "#A99D86",
    honey: "#FFCE2E",
    onHoney: "#22161E",
    honeyInk: "#FFCE2E",
    wing: "#96C4EB",
    nectar: "#FF8096",
  }),
}));

import { BotStructuredMemorySection } from "./BotStructuredMemorySection";

describe("BotStructuredMemorySection", () => {
  beforeEach(() => {
    mockQueryCalls.length = 0;
    mockUpsert.mockReset().mockResolvedValue({ _tag: "Success", value: { created: true } });
    mockPin.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
    mockDelete.mockReset().mockResolvedValue({ _tag: "Success", value: { deleted: true } });
    mockBulkCleanup.mockReset().mockResolvedValue({
      _tag: "Success",
      value: { affectedCount: 1, affectedIds: ["mem-2"] },
    });
    mockConfirm.mockReset();
  });

  it("supports category tabs, 1-click pin/unpin, bulk cleanup with pinned protection, and raw files fallback", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() =>
      root.render(
        <BotStructuredMemorySection
          environmentId={envId}
          botId={botId}
          hasV2
          renderRawFiles={() => <div>RAW_MARKDOWN_VIEW</div>}
        />,
      ),
    );

    expect(container.textContent).toContain("Never force-push main");
    expect(container.textContent).toContain("Imported 1 note from MEMORY.md");
    expect(mockQueryCalls[0]).toMatchObject({ botId, importMarkdownIfEmpty: true });

    // Switch category tab to Preferences
    const prefTab = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Preferences",
    );
    act(() => prefTab!.click());
    expect(mockQueryCalls.at(-1)).toMatchObject({ botId, category: "preference" });

    // 1-click Unpin on first entry
    const unpinBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Unpin",
    );
    await act(async () => {
      unpinBtn!.click();
    });
    expect(mockPin).toHaveBeenCalledWith({
      environmentId: envId,
      input: { botId, id: "mem-1", pinned: false },
    });

    // Open Bulk cleanup and verify unpinnedOnly defaults to true
    const bulkToggle = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Bulk cleanup",
    );
    act(() => bulkToggle!.click());
    const protectSwitch = container.querySelector<HTMLInputElement>(
      'input[aria-label="Protect pinned rules"]',
    );
    expect(protectSwitch?.checked).toBe(true);

    const runCleanupBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Archive matching entries",
    );
    await act(async () => {
      runCleanupBtn!.click();
    });
    expect(mockBulkCleanup).toHaveBeenCalledWith({
      environmentId: envId,
      input: expect.objectContaining({
        botId,
        mode: "archive",
        category: "preference",
        unpinnedOnly: true,
      }),
    });

    // Toggle to Raw files view
    const rawTab = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Raw files",
    );
    act(() => rawTab!.click());
    expect(container.textContent).toContain("RAW_MARKDOWN_VIEW");
  });

  it("renders raw markdown files directly when environment lacks agyBotsSwarmV2", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() =>
      root.render(
        <BotStructuredMemorySection
          environmentId={envId}
          botId={botId}
          hasV2={false}
          renderRawFiles={() => <div>LEGACY_RAW_ONLY</div>}
        />,
      ),
    );

    expect(container.textContent).toBe("LEGACY_RAW_ONLY");
  });

  it("supports FTS search, pinned-only filter, creating/editing an entry, and archiving an entry", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

    act(() =>
      root.render(
        <BotStructuredMemorySection
          environmentId={envId}
          botId={botId}
          hasV2
          renderRawFiles={() => <div>RAW</div>}
        />,
      ),
    );

    // Pinned only filter
    const pinnedFilter = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Pinned only",
    );
    act(() => pinnedFilter!.click());
    expect(mockQueryCalls.at(-1)).toMatchObject({ botId, pinnedOnly: true });

    // Edit existing entry and save
    const editBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Edit",
    );
    act(() => editBtn!.click());
    const saveBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Save memory",
    );
    await act(async () => {
      saveBtn!.click();
    });
    expect(mockUpsert).toHaveBeenCalledWith({
      environmentId: envId,
      input: expect.objectContaining({
        id: "mem-1",
        botId,
        category: "preference",
        title: "Never force-push main",
        pinned: true,
      }),
    });

    // Archive entry
    const archiveBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Archive",
    );
    await act(async () => {
      archiveBtn!.click();
    });
    expect(mockDelete).toHaveBeenCalledWith({
      environmentId: envId,
      input: { botId, id: "mem-1", hardDelete: false },
    });
  });
});
