import type { ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";

import { useMessages } from "../../../i18n/messages.ts";
import { useSelectedSplitDetail } from "../../../navigation/rootNavigation.ts";
import { selectSplitDetail, useSplitRole } from "../../../navigation/splitView.ts";
import type { DetailRoutes } from "../../../routes.ts";
import { useBotDetail, useEnsureBotMainThread } from "../../../state/agyBots.ts";
import {
  beginNewChat,
  newChatDraftAtom,
  newChatDraftKey,
  updateNewChat,
} from "../../../state/newChat.ts";
import { appAtomRegistry } from "../../../state/registry.ts";
import { queueComposerDraft } from "../../thread/Composer.tsx";
import { NitroBotDetailScreen } from "../bots/NitroBotDetailScreen.tsx";
import { NitroBotHatchEditorScreen } from "../bots/NitroBotHatchEditorScreen.tsx";
import { NitroBotsHubScreen } from "../bots/NitroBotsHubScreen.tsx";
import { NitroNeedsYouScreen } from "../needs-you/NitroNeedsYouScreen.tsx";
import { NitroSpacesScreen } from "../spaces/NitroSpacesScreen.tsx";
import { NitroSwarmSheet } from "../swarm/NitroSwarmSheet.tsx";
import { NitroConsolidationReviewScreen } from "../unification/NitroConsolidationReviewScreen.tsx";
import { NitroEscalateToSwarmScreen } from "../unification/NitroEscalateToSwarmScreen.tsx";
import {
  buildSpaceSwarmDraftPrompt,
  resolveBotEditorDoneAction,
  resolveSelectedBotKey,
  type AgyDetailRoutes,
} from "./agyDetailRoutes.ts";

type AgyStackNavigation = StackNavigationProp<DetailRoutes>;

/** Root screen adapter for the `"bots"` tab and its Settings overflow entry. */
export function NitroBotsHubRoute(props: { readonly inOverflow?: boolean } = {}) {
  const navigation = useNavigation<AgyStackNavigation>();
  const splitRole = useSplitRole();
  const selectedDetail = useSelectedSplitDetail("BotsTab");
  const selectedBotKey = props.inOverflow === true ? null : resolveSelectedBotKey(selectedDetail);

  return (
    <NitroBotsHubScreen
      selectedBotKey={selectedBotKey}
      onOpenBotDetail={(params) =>
        selectSplitDetail(navigation, splitRole, "NitroBotDetail", params)
      }
      onOpenBotEditor={(params) => navigation.push("NitroBotEditor", params)}
      onOpenNeedsYou={(params) => selectSplitDetail(navigation, splitRole, "NitroNeedsYou", params)}
      onOpenSpaces={(params) => selectSplitDetail(navigation, splitRole, "NitroSpaces", params)}
      onOpenThread={(params) => selectSplitDetail(navigation, splitRole, "Thread", params)}
      onOpenEscalateToSwarm={(params) => navigation.push("NitroEscalateToSwarm", params)}
    />
  );
}

/** Overflow screen adapter for SettingsTab when `"bots"` is not pinned to the bottom bar. */
export function OverflowBotsRoute() {
  return <NitroBotsHubRoute inOverflow />;
}

/** Detail route adapter for `NitroBotDetailScreen`. */
export function NitroBotDetailRoute() {
  const navigation = useNavigation<AgyStackNavigation>();
  const routeParams = useRoute().params as AgyDetailRoutes["NitroBotDetail"] | undefined;

  return (
    <NitroBotDetailScreen
      {...(routeParams?.environmentId !== undefined
        ? { environmentId: routeParams.environmentId }
        : {})}
      {...(routeParams?.botId !== undefined ? { botId: routeParams.botId } : {})}
      {...(routeParams?.initialSection !== undefined
        ? { initialSection: routeParams.initialSection }
        : {})}
      onOpenThread={(params) => navigation.push("Thread", params)}
      onOpenBotEditor={(params) =>
        navigation.push("NitroBotEditor", {
          environmentId: params.environmentId,
          botId: params.botId,
          mode: "edit",
        })
      }
      onOpenEscalateToSwarm={(params) => navigation.push("NitroEscalateToSwarm", params)}
      onOpenSpaces={(params) =>
        navigation.push("NitroSpaces", {
          environmentId: params.environmentId,
          ...(params.botId !== undefined ? { filterBotId: params.botId } : {}),
        })
      }
      onOpenSwarm={(params) =>
        navigation.push("NitroSwarmSheet", {
          environmentId: params.environmentId,
          threadId: params.threadId,
        })
      }
    />
  );
}

/** Sheet route adapter for `NitroBotHatchEditorScreen`. */
export function NitroBotEditorRoute() {
  const navigation = useNavigation<AgyStackNavigation>();
  const routeParams = useRoute().params as AgyDetailRoutes["NitroBotEditor"];
  const hadEditingBot = routeParams?.botId !== undefined;

  return (
    <NitroBotHatchEditorScreen
      {...(routeParams?.environmentId !== undefined
        ? { environmentId: routeParams.environmentId }
        : {})}
      {...(routeParams?.botId !== undefined ? { botId: routeParams.botId } : {})}
      {...(routeParams?.mode !== undefined ? { initialMode: routeParams.mode } : {})}
      onCancel={() => {
        if (navigation.canGoBack()) navigation.goBack();
      }}
      onDone={(result) => {
        const action = resolveBotEditorDoneAction({
          ...(result.deleted !== undefined ? { deleted: result.deleted } : {}),
          hadEditingBot,
        });
        if (action === "pop-to-root") {
          if (navigation.canGoBack()) navigation.goBack();
          if (hadEditingBot && navigation.canGoBack()) navigation.goBack();
          return;
        }
        if (action === "open-detail") {
          if (navigation.canGoBack()) navigation.goBack();
          navigation.push("NitroBotDetail", {
            environmentId: result.environmentId,
            botId: result.botId,
          });
          return;
        }
        if (navigation.canGoBack()) navigation.goBack();
      }}
    />
  );
}

/** Detail route adapter for `NitroNeedsYouScreen`. */
export function NitroNeedsYouRoute() {
  const navigation = useNavigation<AgyStackNavigation>();
  const routeParams = useRoute().params as AgyDetailRoutes["NitroNeedsYou"];

  return (
    <NitroNeedsYouScreen
      {...(routeParams?.environmentId !== undefined
        ? { environmentId: routeParams.environmentId }
        : {})}
      {...(routeParams?.initialTab !== undefined ? { initialTab: routeParams.initialTab } : {})}
      onOpenThread={(params) => navigation.push("Thread", params)}
      onOpenBotDetail={(params) => navigation.push("NitroBotDetail", params)}
      onOpenSwarm={(params) =>
        navigation.push("NitroSwarmSheet", {
          environmentId: params.environmentId,
          threadId: params.threadId,
        })
      }
      onOpenConsolidationReview={(params) =>
        navigation.push("NitroConsolidationReview", {
          environmentId: params.environmentId,
          threadId: params.threadId,
          ...(params.proposalId !== undefined ? { proposalId: params.proposalId } : {}),
          ...(params.needsYouItemId !== undefined ? { needsYouItemId: params.needsYouItemId } : {}),
        })
      }
      onOpenBrowserPreview={(params) =>
        navigation.push("ThreadBrowserPreview", {
          environmentId: params.environmentId,
          threadId: params.threadId,
          previewTabId: params.previewTabId,
          ...(params.initialUrl !== undefined ? { initialUrl: params.initialUrl } : {}),
        })
      }
    />
  );
}

/** Detail route adapter for `NitroSpacesScreen`. */
export function NitroSpacesRoute() {
  const navigation = useNavigation<AgyStackNavigation>();
  const routeParams = useRoute().params as AgyDetailRoutes["NitroSpaces"];

  return (
    <NitroSpacesScreen
      {...(routeParams?.environmentId !== undefined
        ? { environmentId: routeParams.environmentId }
        : {})}
      {...(routeParams?.initialSpaceId !== undefined
        ? { initialSpaceId: routeParams.initialSpaceId }
        : {})}
      {...(routeParams?.filterBotId !== undefined
        ? { filterBotId: routeParams.filterBotId }
        : routeParams?.botId !== undefined
          ? { filterBotId: routeParams.botId }
          : {})}
      onOpenBotDetail={(params) => navigation.push("NitroBotDetail", params)}
      onStartSwarm={(params) => {
        const leadBotId = params.memberBotIds[0];
        if (leadBotId !== undefined) {
          navigation.push("NitroEscalateToSwarm", {
            environmentId: params.environmentId,
            botId: leadBotId,
            botName: params.spaceName,
            sourceThreadId: null,
          });
          return;
        }
        beginNewChat();
        updateNewChat({ environmentId: params.environmentId });
        const draft = appAtomRegistry.get(newChatDraftAtom);
        if (draft !== null) {
          queueComposerDraft(
            newChatDraftKey(draft.threadId),
            buildSpaceSwarmDraftPrompt(params.spaceName, params.memberBotIds),
          );
        }
        navigation.push("NewChat");
      }}
    />
  );
}

/** Sheet route adapter for `NitroSwarmSheet`. */
export function NitroSwarmSheetRoute() {
  const navigation = useNavigation<AgyStackNavigation>();
  const params = useRoute().params as AgyDetailRoutes["NitroSwarmSheet"];

  return (
    <NitroSwarmSheet
      environmentId={params.environmentId}
      threadId={params.threadId}
      {...(params.initialTab !== undefined ? { initialTab: params.initialTab } : {})}
      onClose={() => {
        if (navigation.canGoBack()) navigation.goBack();
      }}
      onOpenThread={(target) => {
        if (navigation.canGoBack()) navigation.goBack();
        navigation.push("Thread", {
          environmentId: target.environmentId,
          threadId: target.threadId,
          title: target.title,
          subtitle: "",
        });
      }}
      onOpenConsolidation={(target) =>
        navigation.push("NitroConsolidationReview", {
          environmentId: target.environmentId,
          threadId: target.threadId,
          swarmTitle: target.swarmTitle,
          ...(target.proposal !== undefined ? { proposal: target.proposal } : {}),
          ...(target.proposalId !== undefined ? { proposalId: target.proposalId } : {}),
          ...(target.needsYouItemId !== undefined ? { needsYouItemId: target.needsYouItemId } : {}),
        })
      }
    />
  );
}

/** Sheet route adapter for `NitroEscalateToSwarmScreen`. */
export function NitroEscalateToSwarmRoute() {
  const m = useMessages();
  const navigation = useNavigation<AgyStackNavigation>();
  const params = useRoute().params as AgyDetailRoutes["NitroEscalateToSwarm"];
  const botDetail = useBotDetail(params.environmentId, params.botId);
  const ensureMainThread = useEnsureBotMainThread(params.environmentId);

  const botName = params.botName ?? botDetail.data?.bot.name ?? m(msg("Bot"));

  const resolveSourceThreadId = async (): Promise<ThreadId | null> => {
    const existing = botDetail.data?.bot.mainThreadId ?? null;
    if (existing !== null) return existing;
    if (!ensureMainThread.allowed) return null;
    const ensured = await ensureMainThread.run({ botId: params.botId });
    return ensured._tag === "Success" ? ensured.value.threadId : null;
  };

  return (
    <NitroEscalateToSwarmScreen
      environmentId={params.environmentId}
      botId={params.botId}
      botName={botName}
      sourceThreadId={params.sourceThreadId}
      {...(params.projectId !== undefined ? { projectId: params.projectId } : {})}
      resolveSourceThreadId={resolveSourceThreadId}
      onClose={() => {
        if (navigation.canGoBack()) navigation.goBack();
      }}
      onEscalated={() => {
        // Navigation transitions immediately in onOpenSwarm once escalation returns.
      }}
      onOpenSwarm={(target) => {
        if (navigation.canGoBack()) navigation.goBack();
        navigation.push("Thread", {
          environmentId: target.environmentId,
          threadId: target.threadId,
          title: target.title,
          subtitle: "",
        });
        navigation.push("NitroSwarmSheet", {
          environmentId: target.environmentId,
          threadId: target.threadId,
        });
      }}
    />
  );
}

/** Sheet route adapter for `NitroConsolidationReviewScreen`. */
export function NitroConsolidationReviewRoute() {
  const navigation = useNavigation<AgyStackNavigation>();
  const params = useRoute().params as AgyDetailRoutes["NitroConsolidationReview"];

  const close = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };

  return (
    <NitroConsolidationReviewScreen
      environmentId={params.environmentId}
      threadId={params.threadId}
      {...(params.swarmTitle !== undefined ? { swarmTitle: params.swarmTitle } : {})}
      {...(params.proposal !== undefined ? { proposal: params.proposal } : {})}
      {...(params.proposalId !== undefined ? { proposalId: params.proposalId } : {})}
      {...(params.needsYouItemId !== undefined ? { needsYouItemId: params.needsYouItemId } : {})}
      onClose={close}
      onApplied={() => {
        // Screen invokes onClose right after applying learnings.
      }}
      onDismissed={() => {
        // Screen invokes onClose right after dismissing the proposal.
      }}
      onNeedsYouResolved={() => {
        // Screen invokes onClose right after resolving the linked Needs You item.
      }}
    />
  );
}
