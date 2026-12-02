import type {
  BotRecord,
  OrchestrationV2LinkOrigin,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { threadOwningBot } from "./BotOwnership.ts";
import * as BotStore from "./BotStore.ts";

/** Whether the link `origin` names created `bot`, as a link below full access must have. */
export const createdOverLink = (
  bot: Pick<BotRecord, "provenance">,
  origin: Pick<OrchestrationV2LinkOrigin, "sessionId">,
) => bot.provenance?.kind === "thread" && bot.provenance.linkOrigin?.sessionId === origin.sessionId;

/**
 * Whether `thread` is the work of a bot that the link `origin` names created: that bot's main chat
 * or a thread it delegated. Such a link may message and steer it like the threads it started.
 */
export const isLinkBotThread = Effect.fn("BotLinkAccess.isLinkBotThread")(function* (
  origin: Pick<OrchestrationV2LinkOrigin, "sessionId">,
  thread: Pick<OrchestrationV2ThreadShell, "id" | "lineage">,
) {
  // Without bots here, no thread is a bot's.
  const store = yield* Effect.serviceOption(BotStore.BotStore);
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  if (Option.isNone(store) || Option.isNone(threads)) return false;
  const owner = yield* Effect.gen(function* () {
    const bots = yield* store.value.listBots({ includeArchived: true });
    return yield* threadOwningBot(thread, bots, threads.value.getThreadShell);
  }).pipe(Effect.orElseSucceed(() => null));
  return owner !== null && createdOverLink(owner, origin);
});
