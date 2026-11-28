import { BotId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { BotWorkspaceView } from "~/components/bots/BotWorkspaceView";

export const Route = createFileRoute("/_chat/bots/$botId")({
  component: BotWorkspaceRoute,
});

function BotWorkspaceRoute() {
  const { botId } = Route.useParams();
  // A new bot is a new workspace: nothing the last one had open carries over.
  return <BotWorkspaceView botId={BotId.make(botId)} key={botId} />;
}
