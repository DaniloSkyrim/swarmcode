import { BOT_MENTION_KIND, type BotRecord } from "@t3tools/contracts";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";

type MentionableBot = Pick<BotRecord, "id" | "handle" | "name" | "archivedAt">;

export function botMentionMarkdown(bot: MentionableBot): string {
  return formatComposerContextReference({
    kind: BOT_MENTION_KIND,
    contextId: toKindScopedComposerContextId(BOT_MENTION_KIND, bot.id),
    label: bot.name,
  });
}

const HANDLE =
  /(?<![\p{L}\p{N}_/\\@.:-])@([a-z0-9][a-z0-9_-]{0,31})(?![\p{L}\p{N}_/@\\-]|\.[\p{L}\p{N}])/giu;

type MarkdownNode = {
  readonly type: string;
  readonly position?:
    | {
        readonly start: { readonly offset?: number | undefined };
        readonly end: { readonly offset?: number | undefined };
      }
    | undefined;
  readonly children?: ReadonlyArray<MarkdownNode> | undefined;
};

export function resolveTypedBotMentions(text: string, bots: ReadonlyArray<MentionableBot>): string {
  if (!text.includes("@") || bots.length === 0) return text;
  const byHandle = new Map(
    bots.filter((bot) => bot.archivedAt === null).map((bot) => [bot.handle.toLowerCase(), bot]),
  );
  let result = "";
  let cursor = 0;
  const offset = text.startsWith("\uFEFF") ? 1 : 0;
  const visit = (node: MarkdownNode) => {
    if (node.type === "link" || node.type === "linkReference") return;
    if (node.type !== "text") {
      node.children?.forEach(visit);
      return;
    }
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    for (const match of text.slice(start + offset, end + offset).matchAll(HANDLE)) {
      const bot = byHandle.get(match[1]!.toLowerCase());
      if (!bot) continue;
      const position = start + offset + match.index;
      result += text.slice(cursor, position) + botMentionMarkdown(bot);
      cursor = position + match[0].length;
    }
  };
  visit(parseMarkdownWithMath(text));
  return result + text.slice(cursor);
}
