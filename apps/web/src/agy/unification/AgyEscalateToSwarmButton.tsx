import type { BotSummary, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T } from "gt-react";
import { Users } from "lucide-react";

import { Button } from "~/components/ui/button";

import { openEscalateToSwarmDialog } from "./unificationDialogStore";

export interface AgyEscalateToSwarmButtonProps {
  readonly bot: BotSummary;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}

export function AgyEscalateToSwarmButton({
  bot,
  environmentId,
  threadId,
}: AgyEscalateToSwarmButtonProps) {
  const disabled = environmentId === null || threadId === null || bot.archivedAt !== null;

  return (
    <Button
      disabled={disabled}
      onClick={() => {
        if (environmentId === null || threadId === null || bot.archivedAt !== null) {
          return;
        }
        openEscalateToSwarmDialog({
          environmentId,
          botId: bot.id,
          botName: bot.name,
          sourceThreadId: threadId,
        });
      }}
      size="xs"
      variant="outline"
    >
      <Users aria-hidden />
      <span className="hidden sm:inline">
        <T>Escalate to Swarm</T>
      </span>
    </Button>
  );
}
