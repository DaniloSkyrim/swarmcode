import type { AgySwarmExecutiveSummary, AgySwarmExecutiveSummaryStatus } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  CopyIcon,
  FileCode2Icon,
  FileTextIcon,
  GitCommitHorizontalIcon,
  LightbulbIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { toastManager } from "~/components/ui/toast";

const SUMMARY_STATUS_LABELS: Readonly<Record<AgySwarmExecutiveSummaryStatus, string | Msg>> = {
  in_progress: msg("In progress"),
  completed: msg("Completed"),
  partial: msg("Partial"),
  blocked: msg("Blocked"),
};

const SUMMARY_STATUS_VARIANTS: Readonly<
  Record<AgySwarmExecutiveSummaryStatus, "info" | "success" | "warning" | "error">
> = {
  in_progress: "info",
  completed: "success",
  partial: "warning",
  blocked: "error",
};

function withUniqueKeys(
  items: ReadonlyArray<string>,
  prefix: string,
): ReadonlyArray<{ readonly key: string; readonly value: string }> {
  const counts = new Map<string, number>();
  return items.map((value) => {
    const seen = (counts.get(value) ?? 0) + 1;
    counts.set(value, seen);
    return { key: `${prefix}:${value}:${seen}`, value };
  });
}

export function SwarmExecutiveSummaryCard(props: { readonly summary: AgySwarmExecutiveSummary }) {
  const gt = useGT();
  const resolve = useMessages();
  const { summary } = props;
  const verificationItems = withUniqueKeys(summary.verificationEvidence, "verify");
  const decisionItems = withUniqueKeys(summary.keyDecisions, "decision");
  const openIssueItems = withUniqueKeys(summary.openIssues, "issue");

  const copyPath = (path: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(path).then(
      () => toastManager.add({ type: "success", title: gt`Copied path` }),
      () => toastManager.add({ type: "error", title: gt`Could not copy path` }),
    );
  };

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border/75 bg-card/70 px-3.5 py-3"
      data-testid="swarm-executive-summary"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ClipboardCheckIcon aria-hidden className="size-3.5 text-primary" />
          <h3 className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
            <T>Executive summary</T>
          </h3>
        </div>
        <Badge variant={SUMMARY_STATUS_VARIANTS[summary.status]} size="sm">
          {resolve(SUMMARY_STATUS_LABELS[summary.status])}
        </Badge>
      </div>

      <p className="text-sm font-semibold leading-snug text-foreground">{summary.headline}</p>

      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <div className="flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/60 px-2.5 py-1.5">
          <FileCode2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <div className="flex flex-col">
            <span className="font-mono text-xs font-semibold tabular-nums text-foreground">
              {summary.filesChanged}
            </span>
            <span className="text-3xs text-muted-foreground">
              <T>Files</T>
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/60 px-2.5 py-1.5">
          <div className="flex flex-col">
            <span className="font-mono text-xs font-semibold tabular-nums text-success-foreground">
              +{summary.insertions}
            </span>
            <span className="text-3xs text-muted-foreground">
              <T>Insertions</T>
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/60 px-2.5 py-1.5">
          <div className="flex flex-col">
            <span className="font-mono text-xs font-semibold tabular-nums text-destructive-foreground">
              -{summary.deletions}
            </span>
            <span className="text-3xs text-muted-foreground">
              <T>Deletions</T>
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/60 px-2.5 py-1.5">
          <GitCommitHorizontalIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <div className="flex flex-col">
            <span className="font-mono text-xs font-semibold tabular-nums text-foreground">
              {summary.commitsLanded}
            </span>
            <span className="text-3xs text-muted-foreground">
              <T>Commits</T>
            </span>
          </div>
        </div>
      </div>

      {summary.verificationEvidence.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
            <CheckCircle2Icon aria-hidden className="size-3 text-success-foreground" />
            <T>
              Verification evidence (<Var>{summary.verificationEvidence.length}</Var>)
            </T>
          </span>
          <ul className="flex flex-col gap-1">
            {verificationItems.map((entry) => (
              <li
                key={entry.key}
                className="rounded-md border border-border/50 bg-background/50 px-2.5 py-1 font-mono text-2xs text-foreground/90"
              >
                {entry.value}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {decisionItems.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
            <LightbulbIcon aria-hidden className="size-3 text-info-foreground" />
            <T>Key decisions</T>
          </span>
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            {decisionItems.map((entry) => (
              <li key={entry.key} className="flex gap-1.5">
                <span aria-hidden className="text-foreground/50">
                  •
                </span>
                <span className="wrap-anywhere">{entry.value}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {openIssueItems.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-warning-foreground">
            <AlertCircleIcon aria-hidden className="size-3" />
            <T>Open issues</T>
          </span>
          <ul className="flex flex-col gap-1 text-xs text-warning-foreground">
            {openIssueItems.map((entry) => (
              <li key={entry.key} className="flex gap-1.5">
                <span aria-hidden>•</span>
                <span className="wrap-anywhere">{entry.value}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {summary.artifacts.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
            <T>Deliverable artifacts</T>
          </span>
          <ul className="flex flex-col gap-1">
            {summary.artifacts.map((artifact) => (
              <li
                key={`${artifact.label}:${artifact.path}`}
                className="flex items-center gap-2 rounded-md border border-border/55 bg-background/55 px-2.5 py-1.5"
              >
                <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-foreground">
                    {artifact.label}
                  </div>
                  <div className="font-mono text-2xs text-muted-foreground">
                    <MiddleTruncate value={artifact.path} showTitle={false} />
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-micro"
                  aria-label={gt`Copy path`}
                  onClick={() => copyPath(artifact.path)}
                >
                  <CopyIcon />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
