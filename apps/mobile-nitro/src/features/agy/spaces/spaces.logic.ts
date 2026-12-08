import type {
  AgySpace,
  AgySpaceUpsertInput,
  AgySpaceWriteArtifactInput,
  BotId,
  BotSummary,
  SpaceId,
} from "@t3tools/contracts";

import { msg } from "gt-i18n";

import { m } from "../../../i18n/messages.ts";

export type SpacesFilter = "active" | "archived" | "all";

export function filterSpaces(
  spaces: ReadonlyArray<AgySpace>,
  filter: SpacesFilter,
  query = "",
): ReadonlyArray<AgySpace> {
  const normalizedQuery = query.trim().toLowerCase();
  return spaces.filter((space) => {
    if (filter === "active" && space.archivedAt !== null) return false;
    if (filter === "archived" && space.archivedAt === null) return false;
    if (normalizedQuery.length === 0) return true;
    return (
      space.name.toLowerCase().includes(normalizedQuery) ||
      space.description.toLowerCase().includes(normalizedQuery) ||
      space.sharedContext.toLowerCase().includes(normalizedQuery)
    );
  });
}

export function formatArtifactBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return "0 B";
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function normalizeArtifactPath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/");
}

export function isValidArtifactPath(raw: string): boolean {
  const normalized = normalizeArtifactPath(raw);
  if (normalized.length === 0 || normalized.length > 200) return false;
  if (normalized.includes("..")) return false;
  return /^[a-zA-Z0-9._/-]+$/.test(normalized);
}

export function inferArtifactMimeType(relativePath: string): string {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "text/yaml";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".ts") || lower.endsWith(".tsx") || lower.endsWith(".js")) {
    return "text/plain";
  }
  return "text/plain";
}

export function toggleSpaceMemberBot(
  current: ReadonlyArray<BotId>,
  botId: BotId,
): ReadonlyArray<BotId> {
  return current.includes(botId) ? current.filter((id) => id !== botId) : [...current, botId];
}

export function resolveSpaceMemberBots(
  memberBotIds: ReadonlyArray<BotId>,
  availableBots: ReadonlyArray<BotSummary>,
): ReadonlyArray<BotSummary> {
  const byId = new Map(availableBots.map((bot) => [bot.id, bot]));
  const members: BotSummary[] = [];
  for (const id of memberBotIds) {
    const bot = byId.get(id);
    if (bot) members.push(bot);
  }
  return members;
}

export type SpaceUpsertValidation =
  | { readonly ok: true; readonly payload: AgySpaceUpsertInput }
  | { readonly ok: false; readonly error: string };

export function buildSpaceUpsertPayload(input: {
  readonly id?: SpaceId;
  readonly name: string;
  readonly description: string;
  readonly sharedContext: string;
  readonly memberBotIds: ReadonlyArray<BotId>;
}): SpaceUpsertValidation {
  const name = input.name.trim();
  if (name.length === 0) return { ok: false, error: m(msg("Space name is required.")) };
  if (name.length > 120) {
    return { ok: false, error: m(msg("Space name must be 120 characters or fewer.")) };
  }
  return {
    ok: true,
    payload: {
      ...(input.id !== undefined ? { id: input.id } : {}),
      name,
      description: input.description.trim(),
      sharedContext: input.sharedContext,
      memberBotIds: [...new Set(input.memberBotIds)],
    },
  };
}

export type SpaceArtifactWriteValidation =
  | { readonly ok: true; readonly payload: AgySpaceWriteArtifactInput }
  | { readonly ok: false; readonly error: string };

export function buildSpaceArtifactWritePayload(input: {
  readonly spaceId: SpaceId;
  readonly relativePath: string;
  readonly title: string;
  readonly content: string;
  readonly expectedSha256?: string | null;
}): SpaceArtifactWriteValidation {
  const relativePath = normalizeArtifactPath(input.relativePath);
  if (!isValidArtifactPath(relativePath)) {
    return {
      ok: false,
      error: m(msg("Artifact path must be a relative path like notes/summary.md without '..'.")),
    };
  }
  const title = input.title.trim() || relativePath.split("/").pop() || relativePath;
  return {
    ok: true,
    payload: {
      spaceId: input.spaceId,
      relativePath,
      title,
      mimeType: inferArtifactMimeType(relativePath),
      content: input.content,
      ...(input.expectedSha256 !== undefined ? { expectedSha256: input.expectedSha256 } : {}),
    },
  };
}
