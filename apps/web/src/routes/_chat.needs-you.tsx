import { createFileRoute } from "@tanstack/react-router";

import { AgyNeedsYouInboxView } from "../agy/needs-you";

export const Route = createFileRoute("/_chat/needs-you")({
  component: AgyNeedsYouInboxView,
});
