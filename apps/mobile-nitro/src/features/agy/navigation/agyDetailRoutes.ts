import type {
  AgySwarmConsolidationProposal,
  BotId,
  EnvironmentId,
  ProjectId,
  SpaceId,
  ThreadId,
} from "@t3tools/contracts";

import type { SheetStackNavigationOptions } from "../../../navigation/createSheetStackNavigator.tsx";
import type { SelectedSplitDetail } from "../../../navigation/rootNavigation.ts";
import type { AgyNeedsYouFilterTab } from "../../../state/agyNeedsYou.ts";
import type { NitroBotDetailSection } from "../bots/NitroBotDetailScreen.tsx";
import type { SwarmSheetTab } from "../swarm/swarm.logic.ts";

/** Detail stack routes for Swarmcode Bots, Needs You, Spaces, Swarm v2, and Unification screens. */
export type AgyDetailRoutes = {
  NitroBotDetail: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    readonly initialSection?: NitroBotDetailSection;
  };
  NitroBotEditor:
    | {
        readonly environmentId?: EnvironmentId;
        readonly botId?: BotId;
        readonly mode?: "hatch" | "edit";
      }
    | undefined;
  NitroNeedsYou:
    | {
        readonly environmentId?: EnvironmentId;
        readonly initialTab?: AgyNeedsYouFilterTab;
      }
    | undefined;
  NitroSpaces:
    | {
        readonly environmentId?: EnvironmentId;
        readonly initialSpaceId?: SpaceId;
        readonly filterBotId?: BotId;
        readonly botId?: BotId;
      }
    | undefined;
  NitroSwarmSheet: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly initialTab?: SwarmSheetTab;
  };
  NitroEscalateToSwarm: {
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    readonly botName?: string;
    readonly sourceThreadId: ThreadId | null;
    readonly projectId?: ProjectId | null;
  };
  NitroConsolidationReview: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly swarmTitle?: string | null;
    readonly proposal?: AgySwarmConsolidationProposal | null;
    readonly proposalId?: string | null;
    readonly needsYouItemId?: string | null;
  };
};

type PresentationOptions = Pick<SheetStackNavigationOptions, "presentation" | "sheetDetents">;

const sheet = (detent: number): PresentationOptions => ({
  presentation: "formSheet",
  sheetDetents: [detent, 1],
});

/** Native sheet presentations for Agy modal/sheet detail routes; all other Agy routes push normally. */
export const AGY_ROUTE_PRESENTATIONS: Partial<Record<keyof AgyDetailRoutes, PresentationOptions>> =
  {
    NitroBotEditor: sheet(0.9),
    NitroSwarmSheet: sheet(0.85),
    NitroEscalateToSwarm: sheet(0.85),
    NitroConsolidationReview: sheet(0.85),
  };

/** Resolves the selected bot roster key in the Bots split sidebar from the current split detail. */
export function resolveSelectedBotKey(detail: SelectedSplitDetail | null): string | null {
  if (detail === null || detail.name !== "NitroBotDetail") return null;
  const environmentId = detail.params.environmentId;
  const botId = detail.params.botId;
  if (typeof environmentId !== "string" || typeof botId !== "string") return null;
  return `${environmentId}:${botId}`;
}

export type BotEditorDoneAction = "pop-to-root" | "open-detail" | "go-back";

/** Determines navigation after NitroBotHatchEditorScreen finishes saving, hatching, or deleting. */
export function resolveBotEditorDoneAction(input: {
  readonly deleted?: boolean;
  readonly hadEditingBot: boolean;
}): BotEditorDoneAction {
  if (input.deleted === true) return "pop-to-root";
  if (!input.hadEditingBot) return "open-detail";
  return "go-back";
}

/** Builds a prefilled `/swarm` composer prompt when launching a swarm from a Space without a lead bot. */
export function buildSpaceSwarmDraftPrompt(
  spaceName: string,
  memberBotIds: ReadonlyArray<string> = [],
): string {
  const trimmed = spaceName.trim();
  const base =
    trimmed.length > 0
      ? `/swarm Coordinate work for space "${trimmed}"`
      : "/swarm Coordinate work for this space";
  if (memberBotIds.length === 0) return `${base} `;
  return `${base} (${memberBotIds.join(", ")}) `;
}
