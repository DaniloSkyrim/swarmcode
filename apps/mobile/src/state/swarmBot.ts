// Fork: Swarm Bot's reads across every connected environment, on R3 Code's shared bot atoms.
import { useAtomValue } from "@effect/atom-react";
import { createBotEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import type { BotInboxItem, BotListResult, BotSummary, EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments, type EnvironmentPresentation } from "./environments";

export const swarmBotEnvironment = createBotEnvironmentAtoms(connectionAtomRuntime);

/** Requests a bot holds up its work on; the rest of its inbox is news. */
export const WAITING_KINDS: ReadonlyArray<BotInboxItem["kind"]> = [
  "permission_approval",
  "user_question",
];

export interface EnvironmentBots {
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<BotListResult, unknown>;
}

export interface WaitingRequest {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly item: BotInboxItem;
}

const botsAcross = Atom.family((environmentIdsKey: string) => {
  const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
    environmentId,
    // The same input as the bot atoms' own refresh signal, so both share one subscription.
    atom: swarmBotEnvironment.live({ environmentId, input: {} }),
  }));
  return Atom.make((get): ReadonlyArray<EnvironmentBots> =>
    sources.map(({ environmentId, atom }) => ({ environmentId, result: get(atom) })),
  ).pipe(Atom.withLabel(`mobile-swarm-bot:bots-across:${environmentIdsKey}`));
});

/** Pending approvals and questions of every bot that reports one, oldest first. */
const waitingAcross = Atom.family((environmentIdsKey: string) => {
  const bots = botsAcross(environmentIdsKey);
  return Atom.make((get): ReadonlyArray<WaitingRequest> => {
    const waiting: WaitingRequest[] = [];
    for (const { environmentId, result } of get(bots)) {
      if (result._tag !== "Success") continue;
      for (const bot of result.value.bots) {
        if (bot.pendingApprovalsCount + bot.pendingQuestionsCount === 0) continue;
        const inbox = get(
          swarmBotEnvironment.inbox({
            environmentId,
            input: { botId: bot.id, status: "pending" },
          }),
        );
        if (inbox._tag !== "Success") continue;
        for (const item of inbox.value.items) {
          if (WAITING_KINDS.includes(item.kind)) waiting.push({ environmentId, bot, item });
        }
      }
    }
    return waiting.sort((left, right) => left.item.createdAt.localeCompare(right.item.createdAt));
  }).pipe(Atom.withLabel(`mobile-swarm-bot:waiting-across:${environmentIdsKey}`));
});

/** Connected environments whose server has bots. */
export function useSwarmBotEnvironments(): {
  readonly isReady: boolean;
  readonly connected: ReadonlyArray<EnvironmentPresentation>;
  readonly withBots: ReadonlyArray<EnvironmentPresentation>;
} {
  const { environments, isReady } = useEnvironments();
  return {
    isReady,
    connected: environments,
    withBots: environments.filter(
      (environment) => environment.serverConfig?.environment.capabilities.bots === true,
    ),
  };
}

const environmentIdsKey = (environments: ReadonlyArray<EnvironmentPresentation>) =>
  JSON.stringify([...new Set(environments.map((environment) => environment.environmentId))].sort());

export function useBotsAcross(environments: ReadonlyArray<EnvironmentPresentation>) {
  return useAtomValue(botsAcross(environmentIdsKey(environments)));
}

export function useWaitingAcross(environments: ReadonlyArray<EnvironmentPresentation>) {
  return useAtomValue(waitingAcross(environmentIdsKey(environments)));
}

/** One bot, read again whenever the live list moves. */
export function useSwarmBot(environmentId: EnvironmentId, botId: BotSummary["id"]) {
  const result = useAtomValue(swarmBotEnvironment.get({ environmentId, input: { id: botId } }));
  return {
    bot: result._tag === "Success" ? result.value.bot : null,
    status: result._tag === "Success" ? "ready" : result._tag === "Failure" ? "error" : "loading",
  } as const;
}

/** Archived bots, read only while someone looks at them. */
export function useArchivedBots(environmentId: EnvironmentId) {
  const result = useAtomValue(
    swarmBotEnvironment.live({ environmentId, input: { includeArchived: true } }),
  );
  return result._tag === "Success"
    ? result.value.bots.filter((bot) => bot.archivedAt !== null)
    : [];
}
