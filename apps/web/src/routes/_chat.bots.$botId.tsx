import { createFileRoute } from "@tanstack/react-router";

import { BotWorkspaceView } from "~/components/bots/BotWorkspaceView";

export const Route = createFileRoute("/_chat/bots/$botId")({
  component: BotWorkspaceRoute,
});

function BotWorkspaceRoute() {
  const { botId } = Route.useParams();
  return <BotWorkspaceView botId={botId as never} />;
}
