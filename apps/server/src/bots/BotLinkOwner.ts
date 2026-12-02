import type {
  BotId,
  BotRecord,
  EnvironmentId,
  OrchestrationV2LinkOrigin,
  OrchestrationV2LinkedBot,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotService from "./BotService.ts";

const activeBot = Effect.fn("BotLinkOwner.activeBot")(function* (id: BotId) {
  const bots = yield* Effect.serviceOption(BotService.BotService);
  if (Option.isNone(bots)) return null;
  const bot = yield* bots.value.get({ id }).pipe(Effect.orElseSucceed(() => null));
  return bot !== null && bot.archivedAt === null ? bot : null;
});

/**
 * The bot a thread here acts for, named so a linked environment can record it as the owner of
 * work this thread launches there. A thread a linked bot owns passes that owner on.
 */
export const linkedBotClaim = Effect.fn("BotLinkOwner.linkedBotClaim")(function* (
  hereId: EnvironmentId,
  caller: Pick<OrchestrationV2ThreadShell, "id" | "managedByBotId" | "managedByLinkedBot">,
) {
  if (caller.managedByLinkedBot !== undefined) return caller.managedByLinkedBot;
  if (caller.managedByBotId !== undefined) {
    const bot = yield* activeBot(caller.managedByBotId);
    return bot === null ? undefined : { botId: bot.id, environmentId: hereId };
  }
  const service = yield* Effect.serviceOption(BotService.BotService);
  if (Option.isNone(service)) return undefined;
  const bots = yield* service.value
    .list()
    .pipe(Effect.orElseSucceed((): ReadonlyArray<BotRecord> => []));
  const bot = bots.find(
    (candidate) => candidate.mainThreadId === caller.id && candidate.archivedAt === null,
  );
  return bot === undefined ? undefined : { botId: bot.id, environmentId: hereId };
});

/**
 * The owner a linked environment's launch gets here. The claim counts only on work an
 * authenticated link starts, and only labels it: a bot here is still found by `managedByBotId`,
 * which a claim naming another environment never sets.
 */
export const linkedLaunchOwner = Effect.fn("BotLinkOwner.linkedLaunchOwner")(function* (input: {
  readonly hereId: EnvironmentId;
  readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
  readonly claim: OrchestrationV2LinkedBot | undefined;
}) {
  const { hereId, linkOrigin, claim } = input;
  if (linkOrigin === undefined || claim === undefined) return {};
  if (claim.environmentId !== hereId) return { managedByLinkedBot: claim };
  const bot = yield* activeBot(claim.botId);
  return bot === null ? {} : { managedByBotId: bot.id };
});
