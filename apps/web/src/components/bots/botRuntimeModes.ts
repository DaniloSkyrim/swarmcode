import type { RuntimeMode } from "@t3tools/contracts";
import { msg } from "gt-react";

export const BOT_RUNTIME_MODE_LABELS: Record<RuntimeMode, string> = {
  "approval-required": msg("Approval required"),
  "auto-accept-edits": msg("Auto-accept edits"),
  auto: msg("Auto", { $context: "runtime mode" }),
  "full-access": msg("Full access"),
};

export const BOT_RUNTIME_MODES = Object.keys(BOT_RUNTIME_MODE_LABELS) as RuntimeMode[];
