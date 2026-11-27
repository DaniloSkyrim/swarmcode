import type { BotId, BotSummary } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSearchInput, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { BotAvatarBadge } from "./BotAvatarBadge";
import { botHandoffTargetBots, filterBotHandoffTargets } from "./BotHandoffDialog";
import { BotStatusDot } from "./BotStatusDot";

const VISIBLE_TARGET_LIMIT = 6;

export function BotMentionBar({
  bots,
  sourceBotId,
  onSelectBot,
}: {
  readonly bots: readonly BotSummary[];
  readonly sourceBotId: BotId;
  readonly onSelectBot: (botId: BotId) => void;
}) {
  const gt = useGT();
  const [overflowQuery, setOverflowQuery] = useState("");
  const targetBots = botHandoffTargetBots(bots, sourceBotId);
  if (targetBots.length === 0) return null;

  const visibleTargets = targetBots.slice(0, VISIBLE_TARGET_LIMIT);
  const overflowTargets = targetBots.slice(VISIBLE_TARGET_LIMIT);
  const filteredOverflowTargets = filterBotHandoffTargets(overflowTargets, overflowQuery);

  return (
    <section aria-label={gt("Bot handoff shortcuts")} className="px-3 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>Handoff to</T>
        </span>
        {visibleTargets.map((target) => (
          <Tooltip key={target.id}>
            <TooltipTrigger
              render={<Button size="compact" variant="ghost-muted" />}
              onClick={() => onSelectBot(target.id)}
            >
              <BotAvatarBadge avatar={target.avatar} size="sm" />
              <span className="max-w-32 truncate">@{target.handle}</span>
              <BotStatusDot status={target.activity} />
            </TooltipTrigger>
            <TooltipPopup>
              {target.name}
              {target.title ? ` · ${target.title}` : ""}
            </TooltipPopup>
          </Tooltip>
        ))}
        {overflowTargets.length > 0 ? (
          <Menu
            onOpenChange={(open) => {
              if (!open) setOverflowQuery("");
            }}
          >
            <MenuTrigger
              aria-label={gt(
                "{count, plural, one {Show {count} more bot} other {Show {count} more bots}}",
                { count: overflowTargets.length },
              )}
              render={<Button size="compact" variant="ghost-muted" />}
            >
              +{overflowTargets.length}
            </MenuTrigger>
            <MenuPopup align="end" className="w-64" side="top">
              <MenuSearchInput
                autoFocus
                aria-label={gt("Search bots")}
                onChange={(event) => setOverflowQuery(event.currentTarget.value)}
                placeholder={gt("Search bots")}
                value={overflowQuery}
              />
              {filteredOverflowTargets.length === 0 ? (
                <MenuItem disabled>
                  <T>No bots match your search.</T>
                </MenuItem>
              ) : (
                filteredOverflowTargets.map((target) => (
                  <MenuItem key={target.id} onClick={() => onSelectBot(target.id)}>
                    <BotAvatarBadge avatar={target.avatar} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">@{target.handle}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {target.name}
                        {target.title ? ` · ${target.title}` : ""}
                      </span>
                    </span>
                    <BotStatusDot status={target.activity} />
                  </MenuItem>
                ))
              )}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
    </section>
  );
}
