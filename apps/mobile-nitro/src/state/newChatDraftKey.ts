import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";

/** Draft/attachment storage key for a New Chat composer (stable across environment changes). */
export const newChatDraftKey = (threadId: ThreadId): string => `new-chat:${threadId}`;

/** Resolves either an explicit draft key (e.g. `newChatDraftKey`) or a scoped thread ref. */
export const resolveComposerDraftKey = (target: ScopedThreadRef | string): string =>
  typeof target === "string" ? target : `${target.environmentId}:${target.threadId}`;
