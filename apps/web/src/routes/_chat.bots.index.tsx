import { createFileRoute } from "@tanstack/react-router";

import { BotHiveHubView } from "~/components/bots/BotHiveHubView";

export const Route = createFileRoute("/_chat/bots/")({
  component: BotHiveHubView,
});
