import { BotId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import type { BotWorkspaceTabId } from "~/components/bots/BotWorkspaceRightPanel";
import { BotWorkspaceView } from "~/components/bots/BotWorkspaceView";

const BOT_WORKSPACE_TABS = new Set<string>([
  "threads",
  "memory",
  "browser",
  "playbooks",
  "schedules",
  "ecosystem",
]);

function parseManageTab(value: unknown): BotWorkspaceTabId | undefined {
  return typeof value === "string" && BOT_WORKSPACE_TABS.has(value)
    ? (value as BotWorkspaceTabId)
    : undefined;
}

export const Route = createFileRoute("/_chat/bots/$botId")({
  validateSearch: (search: Record<string, unknown>) => {
    const manage = parseManageTab(search.manage);
    return manage === undefined ? {} : { manage };
  },
  component: BotWorkspaceRoute,
});

function BotWorkspaceRoute() {
  const { botId } = Route.useParams();
  const { manage } = Route.useSearch();
  // A new bot is a new workspace: nothing the last one had open carries over.
  return (
    <BotWorkspaceView
      botId={BotId.make(botId)}
      {...(manage === undefined ? {} : { initialManageTab: manage })}
      key={botId}
    />
  );
}
