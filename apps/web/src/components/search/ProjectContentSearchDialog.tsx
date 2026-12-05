import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { Spinner } from "~/components/ui/spinner";
import { AuthFilesystemReadScope, type ProjectContentMatch } from "@t3tools/contracts";

import { plural, T, useGT, useMessages } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { useActiveProjectTarget, type ActiveProjectTarget } from "~/hooks/useActiveProjectTarget";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance, useTheme } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useProjectContentSearch } from "~/state/queries";
import { readEnvironmentScope } from "~/state/session";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { CommandPaletteContent } from "../CommandPaletteContent";
import { Toggle } from "../ui/toggle";
import { HighlightedSearchLine } from "./HighlightedSearchLine";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface ProjectContentSearchDialogProps {
  readonly onOpenChange: (open: boolean) => void;
}

type SearchResultRow =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly path: string;
      readonly name: string;
      readonly directory: string;
      readonly count: number;
      readonly first: boolean;
    }
  | {
      readonly kind: "match";
      readonly key: string;
      readonly path: string;
      readonly match: ProjectContentMatch;
      readonly resultIndex: number;
    };

function splitPath(path: string): { readonly name: string; readonly directory: string } {
  const separator = path.lastIndexOf("/");
  return separator === -1
    ? { name: path, directory: "" }
    : { name: path.slice(separator + 1), directory: path.slice(0, separator) };
}

function buildSearchRows(matches: ReadonlyArray<ProjectContentMatch>): {
  readonly rows: ReadonlyArray<SearchResultRow>;
  readonly rowIndexByResultIndex: ReadonlyArray<number>;
  readonly fileCount: number;
} {
  const groups = new Map<string, Array<ProjectContentMatch & { readonly resultIndex: number }>>();
  matches.forEach((match, resultIndex) => {
    const group = groups.get(match.path);
    const indexedMatch = { ...match, resultIndex };
    if (group) {
      group.push(indexedMatch);
    } else {
      groups.set(match.path, [indexedMatch]);
    }
  });
  const rows: SearchResultRow[] = [];
  const rowIndexByResultIndex = new Array<number>(matches.length);
  let first = true;
  for (const [path, groupedMatches] of groups) {
    const parts = splitPath(path);
    rows.push({
      kind: "header",
      key: `header:${path}`,
      path,
      name: parts.name,
      directory: parts.directory,
      count: groupedMatches.length,
      first,
    });
    first = false;
    for (const entry of groupedMatches) {
      rowIndexByResultIndex[entry.resultIndex] = rows.length;
      rows.push({
        kind: "match",
        key: `${entry.path}:${entry.lineNumber}:${entry.resultIndex}`,
        path,
        match: entry,
        resultIndex: entry.resultIndex,
      });
    }
  }
  return { rows, rowIndexByResultIndex, fileCount: groups.size };
}

function SearchOptionButton(props: {
  readonly active: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          aria-label={props.label}
          disabled={props.disabled}
          pressed={props.active}
          size="segmented"
          variant="segmented"
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.onClick}
        />
      }
      label={props.label}
    >
      <span className="font-mono">{props.children}</span>
    </SharedTooltipTrigger>
  );
}

function EmptyContentSearchDialog() {
  const gt = useGT();
  return (
    <CommandPaletteContent
      aria-label={gt`Search project contents`}
      escapeLabel={gt`Back`}
      footerActionLabel={gt`Open file`}
      inputProps={{ disabled: true, placeholder: gt`Search project contents…` }}
      mode="none"
      panelSize="fill"
      testId="project-content-search"
      value=""
    >
      <p className="m-auto px-6 text-center text-muted-foreground text-sm">
        <T>Open a project to search its files.</T>
      </p>
    </CommandPaletteContent>
  );
}

function OpenContentSearchDialog(props: {
  readonly onOpenChange: (open: boolean) => void;
  readonly target: ActiveProjectTarget;
}) {
  const { target } = props;
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const renderedAppearance = useRenderedAppearance();
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<LegendListRef | null>(null);

  const search = useProjectContentSearch(
    {
      environmentId: target.environmentId,
      cwd: target.cwd,
      query,
      caseSensitive,
      wholeWord,
      useRegex,
    },
    messages,
  );
  const canOpenMatches = search.canReadFiles && !search.isPending && search.error === null;
  const matches = search.matches;
  const [resultsFor, setResultsFor] = useState(matches);
  if (resultsFor !== matches) {
    setResultsFor(matches);
    setSelectedIndex(0);
  }
  const { rows, rowIndexByResultIndex, fileCount } = buildSearchRows(matches);

  const openMatch = useStableCallback((match: ProjectContentMatch) => {
    if (!canOpenMatches || !readEnvironmentScope(target.environmentId, AuthFilesystemReadScope)) {
      return;
    }
    props.onOpenChange(false);
    useRightPanelStore.getState().openFile(target.threadRef, match.path, match.lineNumber);
  });
  const handleHoverSelect = useStableCallback((resultIndex: number) => {
    setSelectedIndex(resultIndex);
  });
  const scrollResultIntoView = (nextIndex: number) => {
    const rowIndex = rowIndexByResultIndex[nextIndex];
    if (rowIndex !== undefined) {
      listRef.current?.scrollToIndex({ index: rowIndex, viewOffset: 36, animated: false });
    }
  };
  const showSearchStatus =
    search.canReadFiles &&
    (search.hasQuery || search.isPending || search.error !== null || search.invalidRegex);

  return (
    <CommandPaletteContent
      aria-label={gt`Search file contents in ${{ project: target.projectName }}`}
      escapeLabel={gt`Back`}
      footerActionLabel={gt`Open file`}
      inputAccessory={
        <div className="absolute inset-e-2.5 top-1/2 flex shrink-0 -translate-y-1/2 items-center gap-0.5 rounded-lg border bg-muted/30 p-0.5">
          <SearchOptionButton
            active={caseSensitive}
            disabled={!search.canReadFiles}
            label={gt`Match case`}
            onClick={() => setCaseSensitive((current) => !current)}
          >
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- match-case glyph; the label carries the meaning */}
            {"Aa"}
          </SearchOptionButton>
          <SearchOptionButton
            active={wholeWord}
            disabled={!search.canReadFiles}
            label={gt`Match whole word`}
            onClick={() => setWholeWord((current) => !current)}
          >
            <span className="underline decoration-2 underline-offset-2">ab</span>
          </SearchOptionButton>
          <SearchOptionButton
            active={useRegex}
            disabled={!search.canReadFiles}
            label={gt`Use regular expression`}
            onClick={() => setUseRegex((current) => !current)}
          >
            .*
          </SearchOptionButton>
        </div>
      }
      inputProps={{
        className: "pe-30",
        disabled: !search.canReadFiles,
        placeholder: gt`Search in ${{ project: target.projectName }}`,
        onKeyDown: (event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" && matches.length > 0) {
            event.preventDefault();
            const nextIndex = (selectedIndex + 1) % matches.length;
            setSelectedIndex(nextIndex);
            scrollResultIntoView(nextIndex);
          } else if (event.key === "ArrowUp" && matches.length > 0) {
            event.preventDefault();
            const nextIndex = (selectedIndex - 1 + matches.length) % matches.length;
            setSelectedIndex(nextIndex);
            scrollResultIntoView(nextIndex);
          } else if (event.key === "Enter") {
            if (!canOpenMatches) {
              event.preventDefault();
              return;
            }
            const match = matches[selectedIndex];
            if (match) {
              event.preventDefault();
              openMatch(match);
            }
          }
        },
      }}
      mode="none"
      onValueChange={setQuery}
      panelSize="fill"
      testId="project-content-search"
      value={query}
    >
      {showSearchStatus ? (
        <div className="flex h-9 shrink-0 items-center border-b px-3 text-xs text-muted-foreground">
          {search.isPending ? (
            <span className="flex items-center gap-2">
              <Spinner size="sm" /> <T>Searching…</T>
            </span>
          ) : search.error ? (
            <span className="text-destructive">{search.error}</span>
          ) : search.invalidRegex ? (
            <span className="text-destructive">
              <T>Invalid regular expression</T>
            </span>
          ) : search.truncated ? (
            gt`${{ results: matches.length.toLocaleString() }}+ results in ${{ files: fileCount.toLocaleString() }} ${plural({ fileCount }, { one: "file", other: "files" })}`
          ) : (
            gt`${{ results: matches.length.toLocaleString() }} ${plural({ resultCount: matches.length }, { one: "result", other: "results" })} in ${{ files: fileCount.toLocaleString() }} ${plural({ fileCount }, { one: "file", other: "files" })}`
          )}
        </div>
      ) : null}

      {matches.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
          {search.isCheckingAccess
            ? gt`Checking file access…`
            : !search.canReadFiles
              ? search.error
              : search.hasQuery && !search.isPending && !search.error
                ? gt`No results found.`
                : gt`Type to search across your project.`}
        </div>
      ) : (
        <LegendList<SearchResultRow>
          ref={listRef}
          data={rows}
          keyExtractor={(row) => row.key}
          getItemType={(row) => row.kind}
          extraData={{ selectedIndex, canOpenMatches, resolvedTheme, renderedAppearance }}
          estimatedItemSize={28}
          drawDistance={300}
          style={{ paddingTop: 8, paddingBottom: 8 }}
          className="min-h-0 flex-1 overflow-x-hidden overscroll-y-contain"
          renderItem={({ item: row }) =>
            row.kind === "header" ? (
              <div
                className={cn(
                  "flex h-8 items-center gap-2 bg-popover/95 px-3 text-xs",
                  !row.first && "mt-2",
                )}
              >
                <PierreEntryIcon
                  pathValue={row.path}
                  kind="file"
                  theme={resolvedTheme}
                  className="size-3.5"
                />
                <span className="font-medium text-foreground">{row.name}</span>
                {row.directory ? (
                  <span className="min-w-0 truncate text-muted-foreground">{row.directory}</span>
                ) : null}
                <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 tabular-nums text-3xs text-muted-foreground">
                  {row.count}
                </span>
              </div>
            ) : (
              <button
                type="button"
                className={cn(
                  "flex h-7 w-full min-w-0 items-center gap-3 px-3 text-left font-mono text-xs hover:bg-accent/60 disabled:pointer-events-none",
                  row.resultIndex === selectedIndex && "bg-accent text-accent-foreground",
                )}
                disabled={!canOpenMatches}
                onMouseEnter={() => handleHoverSelect(row.resultIndex)}
                onClick={() => openMatch(row.match)}
              >
                <span className="w-10 shrink-0 text-right tabular-nums text-muted-foreground/70">
                  {row.match.lineNumber}
                </span>
                <span className="min-w-0 flex-1 truncate whitespace-pre">
                  <HighlightedSearchLine
                    match={row.match}
                    path={row.path}
                    theme={renderedAppearance}
                  />
                </span>
              </button>
            )
          }
        />
      )}
    </CommandPaletteContent>
  );
}

export function ProjectContentSearchDialog(props: ProjectContentSearchDialogProps) {
  const target = useActiveProjectTarget();

  return target ? (
    <OpenContentSearchDialog
      key={`${target.environmentId}:${target.cwd}`}
      onOpenChange={props.onOpenChange}
      target={target}
    />
  ) : (
    <EmptyContentSearchDialog />
  );
}
