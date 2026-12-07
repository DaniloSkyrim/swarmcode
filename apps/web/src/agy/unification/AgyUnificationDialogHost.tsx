import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { SwarmAddWorkerDialog } from "~/components/swarm/SwarmAddWorkerDialog";
import { useAgySwarm } from "~/state/agySwarm";
import { AgyConsolidationModal } from "./AgyConsolidationModal";
import { AgyEscalateToSwarmDialog } from "./AgyEscalateToSwarmDialog";
import {
  closeEscalateToSwarmDialog,
  closeRecruitBotDialog,
  closeSwarmConsolidationModal,
  useEscalateToSwarmDialogRequest,
  useRecruitBotDialogRequest,
  useSwarmConsolidationModalRequest,
} from "./unificationDialogStore";

/**
 * Global host for Swarm-Bot Unification modals triggered via shortcuts,
 * Command Palette, Needs You cards, or BotWorkspaceHeader.
 */
export function AgyUnificationDialogHost() {
  const escalateRequest = useEscalateToSwarmDialogRequest();
  const consolidationRequest = useSwarmConsolidationModalRequest();
  const recruitRequest = useRecruitBotDialogRequest();

  const recruitSwarm = useAgySwarm(
    recruitRequest?.environmentId ?? null,
    recruitRequest?.threadId ?? null,
  );

  return (
    <>
      {escalateRequest !== null ? (
        <AgyEscalateToSwarmDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) closeEscalateToSwarmDialog();
          }}
          environmentId={escalateRequest.environmentId}
          botId={escalateRequest.botId}
          botName={escalateRequest.botName}
          sourceThreadId={escalateRequest.sourceThreadId}
          projectId={escalateRequest.projectId}
          initialGoal={escalateRequest.initialGoal}
        />
      ) : null}

      {consolidationRequest !== null ? (
        <AgyConsolidationModal
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) closeSwarmConsolidationModal();
          }}
          environmentId={consolidationRequest.environmentId}
          threadId={consolidationRequest.threadId}
          swarmTitle={consolidationRequest.swarmTitle}
          proposalId={consolidationRequest.proposalId}
          onApplied={consolidationRequest.onApplied}
        />
      ) : null}

      {recruitRequest !== null && recruitSwarm.swarm !== null ? (
        <SwarmAddWorkerDialog
          open
          initialTab="bot"
          onOpenChange={(nextOpen) => {
            if (!nextOpen) closeRecruitBotDialog();
          }}
          swarm={recruitSwarm.swarm}
          threadRef={scopeThreadRef(recruitRequest.environmentId, recruitRequest.threadId)}
        />
      ) : null}
    </>
  );
}
