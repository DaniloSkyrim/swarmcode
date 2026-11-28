import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ComposerContextRecord, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ComponentType, ReactElement, ReactNode } from "react";

import type { ComposerContextReference } from "../../lib/composerContextReferences";
import { forkMentionProviders, useForkMentionInput } from "../bots/composerMentions";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

export type MentionMenuInput = {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId: ThreadId | null;
  readonly query: string | null;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly now: number;
};

export type MentionOptionProps = {
  readonly optionId: string;
  readonly isActive: boolean;
  readonly onHighlight: () => void;
  readonly onSelect: () => void;
};

export type MentionMenuItem = {
  readonly type: "extension-mention";
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly replacement: string;
  readonly renderOption: (props: MentionOptionProps) => ReactElement;
};

export type MentionSection = {
  readonly id: string;
  readonly label: string;
  readonly items: ReadonlyArray<ComposerCommandItem>;
  readonly layout?: "horizontal";
  readonly replaces?: (item: ComposerCommandItem) => boolean;
  readonly Renderer?: ComponentType<{ children: ReactNode; label: string }>;
};

type MentionChipProps = ComposerContextReference & {
  readonly copyMarkdown?: string | undefined;
  readonly record?: ComposerContextRecord | undefined;
};

export type MentionProvider<Context> = {
  readonly kind: string;
  readonly menu?: (context: Context) => MentionSection | null;
  readonly renderChip?: (props: MentionChipProps) => ReactElement | null;
  readonly resolveTypedTokens?: (prompt: string, environmentId: EnvironmentId) => string;
};

export function useComposerMentionSections(input: MentionMenuInput): MentionSection[] {
  const context = useForkMentionInput(input);
  return forkMentionProviders.flatMap((provider) => provider.menu?.(context) ?? []);
}

export function renderComposerMentionChip(props: MentionChipProps): ReactElement | null {
  return (
    forkMentionProviders.find((provider) => provider.kind === props.kind)?.renderChip?.(props) ??
    null
  );
}

export function resolveTypedComposerMentions(prompt: string, environmentId: EnvironmentId): string {
  return forkMentionProviders.reduce(
    (text, provider) => provider.resolveTypedTokens?.(text, environmentId) ?? text,
    prompt,
  );
}

export function moveInComposerMentionStrip(
  sections: ReadonlyArray<MentionSection>,
  items: ReadonlyArray<ComposerCommandItem>,
  activeItemId: string | null,
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
): string | undefined {
  const strip = sections.find((section) => section.layout === "horizontal")?.items;
  if (!strip?.length) return undefined;
  const stripIndex = strip.findIndex((item) => item.id === activeItemId);
  if (key === "ArrowLeft" || key === "ArrowRight") {
    if (stripIndex < 0) return undefined;
    return strip[(stripIndex + (key === "ArrowRight" ? 1 : -1) + strip.length) % strip.length]?.id;
  }
  const rows = items.slice(strip.length);
  if (stripIndex >= 0)
    return (key === "ArrowDown" ? rows[0] : rows.at(-1))?.id ?? activeItemId ?? undefined;
  if (key === "ArrowUp" && activeItemId === rows[0]?.id) return strip[0]?.id;
  if (key === "ArrowDown" && activeItemId === rows.at(-1)?.id) return strip[0]?.id;
  return undefined;
}
