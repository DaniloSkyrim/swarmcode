import { useAtomValue } from "@effect/atom-react";
import type {
  AgySwarmApplyLearningsResult,
  BotId,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface EscalateToSwarmDialogRequest {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly sourceThreadId: ThreadId;
  readonly projectId?: ProjectId | undefined;
  readonly initialGoal?: string | undefined;
}

export interface SwarmConsolidationModalRequest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly swarmTitle: string;
  readonly proposalId?: string | undefined;
  readonly onApplied?: ((result: AgySwarmApplyLearningsResult) => void) | undefined;
}

export interface RecruitBotDialogRequest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const escalateDialogAtom = Atom.make<EscalateToSwarmDialogRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-agy-unification:escalate-dialog"),
);

const consolidationDialogAtom = Atom.make<SwarmConsolidationModalRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-agy-unification:consolidation-dialog"),
);

const recruitBotDialogAtom = Atom.make<RecruitBotDialogRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-agy-unification:recruit-bot-dialog"),
);

export function openEscalateToSwarmDialog(request: EscalateToSwarmDialogRequest): void {
  appAtomRegistry.set(escalateDialogAtom, request);
}

export function closeEscalateToSwarmDialog(): void {
  appAtomRegistry.set(escalateDialogAtom, null);
}

export function useEscalateToSwarmDialogRequest(): EscalateToSwarmDialogRequest | null {
  return useAtomValue(escalateDialogAtom);
}

export function openSwarmConsolidationModal(request: SwarmConsolidationModalRequest): void {
  appAtomRegistry.set(consolidationDialogAtom, request);
}

export function closeSwarmConsolidationModal(): void {
  appAtomRegistry.set(consolidationDialogAtom, null);
}

export function useSwarmConsolidationModalRequest(): SwarmConsolidationModalRequest | null {
  return useAtomValue(consolidationDialogAtom);
}

export function openRecruitBotDialog(request: RecruitBotDialogRequest): void {
  appAtomRegistry.set(recruitBotDialogAtom, request);
}

export function closeRecruitBotDialog(): void {
  appAtomRegistry.set(recruitBotDialogAtom, null);
}

export function useRecruitBotDialogRequest(): RecruitBotDialogRequest | null {
  return useAtomValue(recruitBotDialogAtom);
}

const MAX_MEMBER_NAME_LENGTH = 24;
const RESERVED_MEMBER_NAMES = new Set(["all", "coordinator"]);

/**
 * Sanitizes a bot handle or display name into a valid `AgySwarmMemberName`
 * (`^[a-z0-9][a-z0-9_-]{0,23}$`, avoiding reserved names and existing members).
 */
export function sanitizeSwarmMemberName(raw: string, takenNames?: ReadonlySet<string>): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^@+/u, "")
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^[-_]+/u, "")
    .replace(/[-_]+$/u, "");

  let base = cleaned.slice(0, MAX_MEMBER_NAME_LENGTH);
  if (base.length === 0 || !/^[a-z0-9]/u.test(base)) {
    base = "bot";
  }
  if (RESERVED_MEMBER_NAMES.has(base) || base.startsWith("coordinator-")) {
    base = `bot-${base}`.slice(0, MAX_MEMBER_NAME_LENGTH);
  }

  if (!takenNames || !takenNames.has(base)) {
    return base;
  }

  for (let suffix = 2; suffix < 100; suffix += 1) {
    const suffixText = `-${suffix}`;
    const candidate = `${base.slice(0, MAX_MEMBER_NAME_LENGTH - suffixText.length)}${suffixText}`;
    if (!takenNames.has(candidate)) {
      return candidate;
    }
  }
  return base;
}
