import type { BotActivityStatus } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";

import { cn } from "~/lib/utils";

const STATUS_PRESENTATION = {
  working: {
    className: "bg-info",
    label: msg("Working", { $context: "bot status" }),
  },
  needs_approval: {
    className: "bg-warning",
    label: msg("Needs approval", { $context: "bot status" }),
  },
  needs_input: {
    className: "bg-warning",
    label: msg("Needs input", { $context: "bot status" }),
  },
  error: {
    className: "bg-error",
    label: msg("Error", { $context: "bot status" }),
  },
  idle: {
    className: "bg-muted-foreground",
    label: msg("Idle", { $context: "bot status" }),
  },
} as const satisfies Record<BotActivityStatus, { className: string; label: string }>;

/** The bot status in words; resolve it with `useMessages()`. */
export function botActivityLabel(status: BotActivityStatus): string {
  return STATUS_PRESENTATION[status].label;
}

export function BotStatusDot({
  status,
  decorative = false,
  className,
}: {
  readonly status: BotActivityStatus;
  readonly decorative?: boolean;
  readonly className?: string;
}) {
  const m = useMessages();
  const presentation = STATUS_PRESENTATION[status];
  return (
    <span
      aria-hidden={decorative || undefined}
      className={cn("inline-flex size-2 shrink-0 rounded-full", presentation.className, className)}
    >
      {decorative ? null : <span className="sr-only">{m(presentation.label)}</span>}
    </span>
  );
}
