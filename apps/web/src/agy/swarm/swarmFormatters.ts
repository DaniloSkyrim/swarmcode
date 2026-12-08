import { AGY_SWARM_BUDGET_PRESETS } from "@t3tools/client-runtime/agy/selectors";
import type { AgyBotBudgetStatus, AgyOperationalBudget } from "@t3tools/contracts";

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatDurationCompact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  const rounded = Math.floor(seconds);
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const remSec = rounded % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export function budgetBadgeVariant(status: AgyBotBudgetStatus): "success" | "warning" | "error" {
  if (status === "exceeded") return "error";
  if (status === "warning") return "warning";
  return "success";
}

export function parseOptionalPositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.floor(parsed);
}

export function parseOptionalPositiveFloat(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|gif|svg)$/iu.test(path.trim());
}

export interface SwarmBudgetPresetOption {
  readonly id: "none" | "compact" | "standard" | "extended";
  readonly budget: AgyOperationalBudget | null;
}

export const SWARM_BUDGET_PRESETS: ReadonlyArray<SwarmBudgetPresetOption> = [
  { id: "none", budget: null },
  { id: "compact", budget: AGY_SWARM_BUDGET_PRESETS.light },
  { id: "standard", budget: AGY_SWARM_BUDGET_PRESETS.standard },
  { id: "extended", budget: AGY_SWARM_BUDGET_PRESETS.deep },
];
