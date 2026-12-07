import { createFileRoute } from "@tanstack/react-router";

import { AgySpacesView } from "../agy/spaces";

export const Route = createFileRoute("/_chat/spaces")({
  component: AgySpacesView,
});
