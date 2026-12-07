import {
  BotId,
  EnvironmentId,
  SpaceId,
  type AgySpace,
  type AgySpaceArtifact,
  type BotSummary,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockUpsertSpace = vi.fn();
const mockDeleteSpace = vi.fn();
const mockWriteArtifact = vi.fn();
const mockDeleteArtifact = vi.fn();

const ENV = EnvironmentId.make("env-1");
const BOT_1 = BotId.make("bot-1");
const BOT_2 = BotId.make("bot-2");
const SPACE_1 = SpaceId.make("space-1");
const SPACE_2 = SpaceId.make("space-2");

const SAMPLE_BOTS: BotSummary[] = [
  {
    id: BOT_1,
    name: "Architect",
    handle: "architect",
    avatar: { kind: "monogram", value: "AR", color: "info" },
    mainThreadId: null,
    assignedProjectIds: [],
    connectedAppIds: [],
    connectedAppScopes: {},
    defaultRuntimeMode: null,
    preferredModelSelection: null,
    archivedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  } as unknown as BotSummary,
  {
    id: BOT_2,
    name: "QA Sentinel",
    handle: "qa-sentinel",
    avatar: { kind: "monogram", value: "QA", color: "success" },
    mainThreadId: null,
    assignedProjectIds: [],
    connectedAppIds: [],
    connectedAppScopes: {},
    defaultRuntimeMode: null,
    preferredModelSelection: null,
    archivedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  } as unknown as BotSummary,
];

const SAMPLE_SPACES: AgySpace[] = [
  {
    id: SPACE_1,
    name: "Release Train",
    description: "Coordinates release bots",
    icon: null,
    projectIds: [],
    memberBotIds: [BOT_1],
    sharedContext: "Freeze main on Fridays.",
    artifactCount: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-07T08:00:00.000Z",
    archivedAt: null,
  },
  {
    id: SPACE_2,
    name: "Old Migration",
    description: "Completed Q3 work",
    icon: null,
    projectIds: [],
    memberBotIds: [],
    sharedContext: "",
    artifactCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    archivedAt: "2026-11-02T00:00:00.000Z",
  },
];

const SAMPLE_ARTIFACT: AgySpaceArtifact = {
  id: "art-1",
  spaceId: SPACE_1,
  relativePath: "notes/release-plan.md",
  title: "Release Plan",
  mimeType: "text/markdown",
  sizeBytes: 128,
  sha256: "a".repeat(64),
  createdByBotId: BOT_1,
  createdBySwarmId: null,
  updatedAt: "2026-12-07T08:00:00.000Z",
};

vi.mock("react-native", () => ({
  Modal: ({ visible, children }: { visible?: boolean; children?: ReactNode }) =>
    visible ? <div data-testid="modal">{children}</div> : null,
  Platform: { OS: "ios" },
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
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: vi.fn() }),
}));
vi.mock("../../../components/RelativeTime", () => ({ RelativeTime: () => <span>now</span> }));
vi.mock("../../../components/ui/AppBar", () => ({
  AppBar: ({ title, onClose }: { title: string; onClose?: () => void }) => (
    <div>
      <span>{title}</span>
      {onClose ? (
        <button type="button" onClick={onClose}>
          Close
        </button>
      ) : null}
    </div>
  ),
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (next: string) => void;
    accessibilityLabel?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));
vi.mock("../../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: (req: { onConfirm?: () => void }) => req.onConfirm?.(),
}));
vi.mock("../../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../native/NativeScrollViewMarker", () => ({
  NativeScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../state/swarmBot", () => ({
  useSwarmBotEnvironments: () => ({
    isReady: true,
    connected: [],
    withBots: [{ environmentId: ENV, label: "Mac Studio" }],
    withBotsV2: [{ environmentId: ENV, label: "Mac Studio" }],
  }),
  useBotsAcross: () => [
    {
      environmentId: ENV,
      result: { _tag: "Success", value: { bots: SAMPLE_BOTS } },
    },
  ],
  useMobileSpaces: () => ({
    data: { spaces: SAMPLE_SPACES },
    error: null,
    isPending: false,
    isSuccess: true,
  }),
  useMobileSpaceDetail: (_env: EnvironmentId | null, spaceId: SpaceId | null) => ({
    data:
      spaceId === SPACE_1 ? { space: SAMPLE_SPACES[0]!, artifacts: [SAMPLE_ARTIFACT] } : undefined,
    error: null,
    isPending: false,
    isSuccess: true,
  }),
  useMobileSpaceArtifact: () => ({
    data: { artifact: SAMPLE_ARTIFACT, content: "# Release v2.4" },
    error: null,
    isPending: false,
    isSuccess: true,
  }),
  useMobileSpacePermissions: () => ({
    canUpsert: true,
    canDelete: true,
    canWriteArtifact: true,
    canDeleteArtifact: true,
  }),
  useMobileUpsertSpace: () => mockUpsertSpace,
  useMobileDeleteSpace: () => mockDeleteSpace,
  useMobileWriteSpaceArtifact: () => mockWriteArtifact,
  useMobileDeleteSpaceArtifact: () => mockDeleteArtifact,
}));
vi.mock("../../swarm-bot/SwarmBotButton", () => ({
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
vi.mock("../../swarm-bot/swarm-bot-palette", () => ({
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

import { AgySpacesScreen } from "./AgySpacesScreen";

describe("AgySpacesScreen & AgySpaceDetailModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpsertSpace.mockResolvedValue({ space: SAMPLE_SPACES[0], created: false });
    mockDeleteSpace.mockResolvedValue({ deleted: true });
    mockWriteArtifact.mockResolvedValue({ artifact: SAMPLE_ARTIFACT, created: false });
    mockDeleteArtifact.mockResolvedValue({ deleted: true });
  });

  it("lists active/archived spaces, assigns members, edits shared context, and manages artifacts", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(<AgySpacesScreen onClose={vi.fn()} />);
    });

    // Active tab shows Release Train only
    expect(container.querySelector('[data-testid="space-card-space-1"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="space-card-space-2"]')).toBeFalsy();

    // Switch to Archived tab -> restore archived space
    const archivedTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Archived"),
    );
    await act(async () => {
      archivedTab!.click();
    });
    expect(container.querySelector('[data-testid="space-card-space-2"]')).toBeTruthy();
    const restoreBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label") === "Restore Old Migration",
    );
    await act(async () => {
      restoreBtn!.click();
    });
    expect(mockDeleteSpace).toHaveBeenCalledWith(ENV, { spaceId: SPACE_2, mode: "unarchive" });

    // Switch back to Active and open Release Train detail modal
    const activeTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Active"),
    );
    await act(async () => {
      activeTab!.click();
    });
    const openSpaceBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label") === "Open space Release Train",
    );
    await act(async () => {
      openSpaceBtn!.click();
    });

    // Save shared context
    const saveSpaceBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Save space",
    );
    await act(async () => {
      saveSpaceBtn!.click();
    });
    expect(mockUpsertSpace).toHaveBeenCalledWith(
      ENV,
      expect.objectContaining({
        id: SPACE_1,
        name: "Release Train",
        sharedContext: "Freeze main on Fridays.",
      }),
    );

    // Switch to Members tab and assign QA Sentinel
    const membersTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Members"),
    );
    await act(async () => {
      membersTab!.click();
    });
    const qaChip = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("QA Sentinel"),
    );
    await act(async () => {
      qaChip!.click();
    });
    expect(mockUpsertSpace).toHaveBeenCalledWith(
      ENV,
      expect.objectContaining({
        id: SPACE_1,
        memberBotIds: [BOT_1, BOT_2],
      }),
    );

    // Switch to Artifacts tab, open artifact, save, and delete
    const artifactsTab = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.startsWith("Artifacts"),
    );
    await act(async () => {
      artifactsTab!.click();
    });
    const openArtifactBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label") === "Open artifact Release Plan",
    );
    await act(async () => {
      openArtifactBtn!.click();
    });
    const saveArtifactBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Save artifact",
    );
    await act(async () => {
      saveArtifactBtn!.click();
    });
    expect(mockWriteArtifact).toHaveBeenCalledWith(
      ENV,
      expect.objectContaining({
        spaceId: SPACE_1,
        relativePath: "notes/release-plan.md",
        content: "# Release v2.4",
      }),
    );

    const deleteArtifactBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-label") === "Delete artifact Release Plan",
    );
    await act(async () => {
      deleteArtifactBtn!.click();
    });
    expect(mockDeleteArtifact).toHaveBeenCalledWith(ENV, {
      spaceId: SPACE_1,
      relativePath: "notes/release-plan.md",
      expectedSha256: SAMPLE_ARTIFACT.sha256,
    });

    await act(async () => {
      root.unmount();
    });
  });
});
