import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgySwarmWorktreeDiffResult, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, FileCode2Icon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import { agySwarmEnvironment } from "~/state/agySwarm";
import { useAtomCommand } from "~/state/use-atom-command";

export function SwarmWorktreeDiffDrawer(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly threadRef: ScopedThreadRef;
  readonly memberName: string | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [loadedState, setLoadedState] = useState<{
    readonly requestKey: string | null;
    readonly error: string | null;
    readonly diffResult: AgySwarmWorktreeDiffResult | null;
  }>({
    requestKey: null,
    error: null,
    diffResult: null,
  });
  const [refreshToken, setRefreshToken] = useState(0);

  const canReadDiff = useAtomValue(
    agySwarmEnvironment.worktreeDiff.permissionAtom(props.threadRef.environmentId),
  );
  const fetchWorktreeDiff = useAtomCommand(agySwarmEnvironment.worktreeDiff, {
    label: "load worker worktree diff",
    reportFailure: false,
  });

  const requestKey =
    props.open && props.memberName && canReadDiff
      ? `${props.threadRef.environmentId}:${props.threadRef.threadId}:${props.memberName}:${refreshToken}`
      : null;

  const loadDiff = useEffectEvent(
    (activeKey: string, memberName: string, isCancelled: () => boolean) => {
      void fetchWorktreeDiff({
        environmentId: props.threadRef.environmentId,
        input: {
          threadId: props.threadRef.threadId,
          name: memberName,
        },
      }).then((result) => {
        if (isCancelled()) return;
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) return;
          setLoadedState((current) => ({
            requestKey: activeKey,
            diffResult: current.diffResult,
            error:
              thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
              gt`Could not load worktree diff.`,
          }));
          return;
        }
        setLoadedState({
          requestKey: activeKey,
          error: null,
          diffResult: result.value,
        });
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches live worktree diff from server when drawer opens or refreshes
  useEffect(() => {
    if (requestKey === null || !props.memberName) return;
    let cancelled = false;
    loadDiff(requestKey, props.memberName, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [requestKey, props.memberName]);

  const loading = requestKey !== null && loadedState.requestKey !== requestKey;
  const error = loadedState.error;
  const diffResult = loadedState.diffResult;
  const diffEntries = diffResult?.diff
    ? diffResult.diff.split("\n").map((line, lineNumber) => ({
        id: `L${lineNumber + 1}`,
        line,
      }))
    : [];

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetPopup side="right" className="max-w-2xl">
        <SheetHeader>
          <div className="flex items-center justify-between gap-2 pe-8">
            <SheetTitle>
              {props.memberName ? (
                <T>
                  Worktree diff · @<Var>{props.memberName}</Var>
                </T>
              ) : (
                <T>Worktree diff</T>
              )}
            </SheetTitle>
            <Button
              type="button"
              variant="outline"
              size="micro"
              disabled={loading || !canReadDiff}
              onClick={() => setRefreshToken((count) => count + 1)}
            >
              <RefreshCwIcon />
              <T>Refresh</T>
            </Button>
          </div>
          <SheetDescription>
            {diffResult ? (
              <span className="inline-flex flex-wrap items-center gap-1.5 font-mono text-2xs">
                <GitBranchIcon aria-hidden className="size-3" />
                <span>{diffResult.branch}</span>
                <span>→</span>
                <span>{diffResult.baseRef}</span>
              </span>
            ) : (
              <T>Inspect changed files and patch lines for this worker's branch.</T>
            )}
          </SheetDescription>
        </SheetHeader>

        <div
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6"
          data-testid="swarm-worktree-diff-drawer"
        >
          {loading && !diffResult ? (
            <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>
                <T>Loading worktree diff…</T>
              </span>
            </div>
          ) : null}

          {error ? (
            <Alert variant="error">
              <AlertTriangleIcon />
              <AlertTitle>
                <T>Could not load diff</T>
              </AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {diffResult?.dirty ? (
            <Alert variant="warning" data-testid="swarm-worktree-diff-dirty">
              <AlertTriangleIcon />
              <AlertTitle>
                <T>Uncommitted changes in worktree</T>
              </AlertTitle>
              <AlertDescription>
                <span className="font-mono text-2xs">{diffResult.dirtyFiles.join(", ")}</span>
              </AlertDescription>
            </Alert>
          ) : null}

          {diffResult ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  <T>
                    Changed files (<Var>{diffResult.files.length}</Var>)
                  </T>
                </span>
                {diffResult.truncated ? (
                  <Badge variant="warning" size="sm" data-testid="swarm-worktree-diff-truncated">
                    <T>Diff truncated</T>
                  </Badge>
                ) : null}
              </div>

              {diffResult.files.length === 0 && diffEntries.length === 0 ? (
                <Empty size="compact">
                  <EmptyHeader>
                    <EmptyTitle>
                      <T>No changes compared to base</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      <T>This worktree matches its base ref cleanly.</T>
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <>
                  {diffResult.files.length > 0 ? (
                    <ul
                      className="flex flex-col gap-1 rounded-lg border border-border/60 bg-card/50 p-2"
                      data-testid="swarm-worktree-diff-files"
                    >
                      {diffResult.files.map((file) => (
                        <li
                          key={file.path}
                          className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted/40"
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <FileCode2Icon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                            <Badge variant="outline" size="sm">
                              {file.status}
                            </Badge>
                            <span className="truncate font-mono text-2xs text-foreground">
                              {file.path}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums">
                            <span className="text-success-foreground">+{file.additions}</span>
                            <span className="text-destructive-foreground">-{file.deletions}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {diffEntries.length > 0 ? (
                    <div
                      className="overflow-x-auto rounded-lg border border-border/65 bg-background font-mono text-2xs leading-5"
                      data-testid="swarm-worktree-diff-patch"
                    >
                      {diffEntries.map(({ id, line }) => {
                        const isAdd = line.startsWith("+") && !line.startsWith("+++");
                        const isDel = line.startsWith("-") && !line.startsWith("---");
                        const isHunk = line.startsWith("@@");
                        return (
                          <div
                            key={id}
                            className={cn(
                              "whitespace-pre px-3 py-0.5",
                              isAdd && "bg-success/12 text-success-foreground",
                              isDel && "bg-destructive/12 text-destructive-foreground",
                              isHunk && "bg-info/10 text-info-foreground",
                            )}
                          >
                            {line || " "}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              )}
            </>
          ) : null}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
