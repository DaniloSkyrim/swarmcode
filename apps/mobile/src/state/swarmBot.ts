// Fork: Swarm Bot's reads across every connected environment, on R3 Code's shared bot atoms.
import { useAtomValue } from "@effect/atom-react";
import { createBotEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import type { BotListResult, BotSummary, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { mobileBotThreadOwners, mobileThreadOwnerKey } from "../features/swarm-bot/swarm-bot-logic";
import { resolveThreadListV2Status } from "../features/threads/threadListV2";
import { useThreadShells } from "./entities";
import { useEnvironments, type EnvironmentPresentation } from "./environments";

export const swarmBotEnvironment = createBotEnvironmentAtoms(connectionAtomRuntime);

export type WaitingRequestKind = "permission_approval" | "user_question";

export interface EnvironmentBots {
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<BotListResult, unknown>;
}

export interface WaitingRequest {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly threadEnvironmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly kind: WaitingRequestKind;
  readonly title: string;
  readonly timestamp: string;
}

const botsAcross = Atom.family((environmentIdsKey: string) => {
  const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
    environmentId,
    // Share the single includeArchived subscription across active/archived views and per-bot refreshes.
    atom: swarmBotEnvironment.live({ environmentId, input: { includeArchived: true } }),
  }));
  return Atom.make((get): ReadonlyArray<EnvironmentBots> =>
    sources.map(({ environmentId, atom }) => ({ environmentId, result: get(atom) })),
  ).pipe(Atom.withLabel(`mobile-swarm-bot:bots-across:${environmentIdsKey}`));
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

/** Pending approvals and questions derived from each bot's owned threads, oldest first. */
export function useWaitingAcross(
  environments: ReadonlyArray<EnvironmentPresentation>,
): ReadonlyArray<WaitingRequest> {
  const across = useBotsAcross(environments);
  const shells = useThreadShells();
  const botOwners: Array<BotSummary & { readonly environmentId: EnvironmentId }> = [];
  for (const { environmentId, result } of across) {
    if (result._tag !== "Success") continue;
    for (const bot of result.value.bots) {
      if (bot.archivedAt === null) botOwners.push({ ...bot, environmentId });
    }
  }
  if (botOwners.length === 0) return [];
  const owners = mobileBotThreadOwners(botOwners, shells);
  const waiting: WaitingRequest[] = [];
  for (const thread of shells) {
    if (thread.archivedAt !== null) continue;
    const owner = owners.get(mobileThreadOwnerKey(thread));
    if (owner === undefined) continue;
    const status = resolveThreadListV2Status({ ...thread, pendingGuestMessageCount: 0 });
    if (status !== "approval" && status !== "input") continue;
    waiting.push({
      environmentId: owner.environmentId,
      bot: owner,
      threadEnvironmentId: thread.environmentId,
      threadId: thread.id,
      kind: status === "approval" ? "permission_approval" : "user_question",
      title: thread.title,
      timestamp: thread.pendingUserInputAt ?? thread.updatedAt,
    });
  }
  return waiting.sort((left, right) => left.timestamp.localeCompare(right.timestamp));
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
