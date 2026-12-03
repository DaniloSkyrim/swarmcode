import type { BotRecord } from "@t3tools/contracts";

export const botMainThreadTitle = (name: string) => name;
// Main chats R3 titled before bots became pinned threads; the one-time pin step renames them.
export const legacyBotMainThreadTitle = (name: string) => `${name} main`;
export const botRoutineTitlePrefix = (name: string) => `${name} · `;

const identityHeading = ({ name, handle }: Pick<BotRecord, "name" | "handle">) =>
  `# ${name} (@${handle})`;

export function renameBotIdentityHeading(
  prompt: string,
  previous: Pick<BotRecord, "name" | "handle">,
  next: Pick<BotRecord, "name" | "handle">,
) {
  const end = prompt.search(/[\r\n]/);
  const firstLine = end === -1 ? prompt : prompt.slice(0, end);
  if (firstLine !== identityHeading(previous)) return prompt;
  return identityHeading(next) + (end === -1 ? "" : prompt.slice(end));
}
