#!/usr/bin/env bash
# The agy sync's stages (see docs/agy-fork.md), shared by its workflow, its repair agent
# and a maintainer syncing by hand.
#   bash scripts/agy/sync.sh merge <upstream-ref>   merge; leaves unresolved conflicts in place
#   bash scripts/agy/sync.sh merge-r3 <r3-ref>      merge R3 Code the same way (after upstream)
#   bash scripts/agy/sync.sh accept <head> <model>  commit a repair agent's work (the workflow's)
#   bash scripts/agy/sync.sh regen                  regenerate i18n catalogs and commit them
#   bash scripts/agy/sync.sh check [all|hooks|brand|typecheck|tests]
# Logs go to $LOG_DIR. When a check fails, `check all` still runs the rest, then writes
# the failed names to $LOG_DIR/failed-checks and the first failed log's name to $LOG_DIR/failure-log.
set -uo pipefail

LOG_DIR="${LOG_DIR:-$(mktemp -d)}"
mkdir -p "$LOG_DIR"

# Generated files that always take upstream's side in a conflict and are regenerated after.
CATALOGS=(apps/web/src/i18n/translations apps/mobile/src/i18n/translations apps/desktop/src/i18n/translations)

PRUNED_LIST=".agy-pruned"
PRUNED_RULES=()
PRUNED_KEEP=()

load_pruned_rules() {
  PRUNED_RULES=()
  PRUNED_KEEP=()
  [[ -f "$PRUNED_LIST" ]] || return 0
  local line
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    if [[ "$line" == \!* ]]; then
      PRUNED_KEEP+=("${line#!}")
    else
      PRUNED_RULES+=("$line")
    fi
  done < "$PRUNED_LIST"
}

is_pruned_path() {
  local file="$1" keep rule
  for keep in "${PRUNED_KEEP[@]}"; do
    [[ "$file" == "$keep" ]] && return 1
  done
  for rule in "${PRUNED_RULES[@]}"; do
    if [[ "$rule" == */ ]]; then
      [[ "$file" == "$rule"* ]] && return 0
    else
      [[ "$file" == "$rule" ]] && return 0
    fi
  done
  return 1
}

prune_merged_tree() {
  load_pruned_rules
  (( ${#PRUNED_RULES[@]} == 0 )) && return 0
  local file
  while IFS= read -r file; do
    if is_pruned_path "$file"; then
      echo "Re-pruning $file (.agy-pruned)"
      git rm -rf --ignore-unmatch -- "$file" >/dev/null 2>&1 || true
    fi
  done < <(git diff --cached --name-only --diff-filter=A)
}

merge() {
  local ref="$1" lock_resolved=false conflicts remaining=()
  load_pruned_rules
  if git merge --no-edit -m "Merge upstream/main into agy" "$ref"; then
    echo "lock_resolved=false"
    return 0
  fi
  mapfile -t conflicts < <(git diff --name-only --diff-filter=U)
  if (( ${#conflicts[@]} == 0 )); then
    echo "The merge failed without conflicts."
    return 1
  fi
  for file in "${conflicts[@]}"; do
    if is_pruned_path "$file"; then
      echo "Re-pruning conflicted $file (.agy-pruned)"
      git rm -rf --ignore-unmatch -- "$file" >/dev/null 2>&1 || true
      continue
    fi
    case "$file" in
      pnpm-lock.yaml | apps/web/src/i18n/translations/* | apps/mobile/src/i18n/translations/* | \
        apps/desktop/src/i18n/translations/*)
        echo "Taking upstream for $file"
        if [[ "$file" == pnpm-lock.yaml ]]; then lock_resolved=true; fi
        git checkout --theirs -- "$file" || git rm -f -- "$file"
        git add -- "$file" 2>/dev/null || true
        ;;
      *) remaining+=("$file") ;;
    esac
  done
  prune_merged_tree
  echo "lock_resolved=$lock_resolved"
  if (( ${#remaining[@]} > 0 )); then
    echo "Unresolved merge conflicts:"
    printf '  %s\n' "${remaining[@]}"
    return 1
  fi
  git commit --no-edit
}

# R3 Code (rohit3a/t3code feat/bots-v1) is T3 Code plus Bots. It is merged after upstream, and
# never changes the fork's CI, sync tooling or agent instructions (R3's send PRs to R3): those keep agy's side.
R3_KEEP_OURS=(.github scripts/agy AGENTS.md .agy-pruned)

merge_r3() {
  local ref="$1" lock_resolved=false conflicts remaining=()
  load_pruned_rules
  if git merge-base --is-ancestor "$ref" HEAD; then
    echo "agy already has R3 Code $ref."
    echo "lock_resolved=false"
    return 0
  fi
  git merge --no-commit --no-ff "$ref"
  if ! git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    echo "The R3 Code merge did not start."
    return 1
  fi
  git rm -rf --ignore-unmatch -- "${R3_KEEP_OURS[@]}" >/dev/null
  git checkout HEAD -- "${R3_KEEP_OURS[@]}"
  mapfile -t conflicts < <(git diff --name-only --diff-filter=U)
  for file in "${conflicts[@]}"; do
    if is_pruned_path "$file"; then
      echo "Re-pruning conflicted $file (.agy-pruned)"
      git rm -rf --ignore-unmatch -- "$file" >/dev/null 2>&1 || true
      continue
    fi
    case "$file" in
      # Upstream's catalogs and the lockfile are regenerated after; agy has the newer upstream.
      pnpm-lock.yaml | apps/web/src/i18n/translations/* | apps/mobile/src/i18n/translations/* | \
        apps/desktop/src/i18n/translations/*)
        echo "Taking agy for $file"
        if [[ "$file" == pnpm-lock.yaml ]]; then lock_resolved=true; fi
        git checkout --ours -- "$file" || git rm -f -- "$file"
        git add -- "$file" 2>/dev/null || true
        ;;
      # R3's own translation overlay; the generator reconciles it with the source.
      apps/web/src/r3/i18n/*)
        echo "Taking R3 Code for $file"
        git checkout --theirs -- "$file" || git rm -f -- "$file"
        git add -- "$file" 2>/dev/null || true
        ;;
      *) remaining+=("$file") ;;
    esac
  done
  prune_merged_tree
  echo "lock_resolved=$lock_resolved"
  if (( ${#remaining[@]} > 0 )); then
    echo "Unresolved merge conflicts:"
    printf '  %s\n' "${remaining[@]}"
    return 1
  fi
  git commit -m "Merge R3 Code ($ref) into agy"
}

# Commits a repair agent's work: refuses a moved HEAD, unresolved conflicts or markers.
accept() {
  local start="$1" model="$2" unmerged markers
  if [[ "$(git rev-parse HEAD)" != "$start" ]]; then
    echo "The agent moved HEAD; refusing its work."
    return 1
  fi
  unmerged="$(git diff --name-only --diff-filter=U)"
  if [[ -n "$unmerged" ]]; then
    printf 'Unresolved conflicts remain:\n%s\n' "$unmerged"
    return 1
  fi
  git add -A
  markers="$(git diff --cached --check 2>&1 | grep 'leftover conflict marker' || true)"
  if [[ -n "$markers" ]]; then
    printf 'Conflict markers left:\n%s\n' "$markers"
    return 1
  fi
  if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    git commit --no-edit
  elif ! git diff --cached --quiet; then
    git commit -m "fix(agy): repair the fork after the upstream and R3 Code sync" \
      -m "Automated by the agy sync with $model."
  fi
}

regen() {
  vp run -r i18n:generate || return 1
  git add -A pnpm-lock.yaml "${CATALOGS[@]}"
  if git diff --cached --quiet; then
    echo "Nothing regenerated."
  else
    git commit -m "chore(agy): regenerate lockfile and i18n catalogs after upstream sync"
  fi
}

check_hooks() { node scripts/agy/check-hooks.ts; }

check_brand() { node scripts/agy/apply-brand.ts --check; }

check_typecheck() {
  local packages=(@t3tools/contracts @t3tools/client-runtime t3 @t3tools/web @t3tools/desktop)
  if [[ -n "$(find apps/mobile/src -iname '*agy*' -o -iname '*swarm*' 2>/dev/null | head -n 1)" ]]; then
    packages+=(@t3tools/mobile)
  fi
  if [[ -n "$(find apps/mobile-nitro/src -iname '*agy*' -o -iname '*swarm*' 2>/dev/null | head -n 1)" ]]; then
    packages+=(@t3tools/mobile-nitro)
  fi
  local raw="$LOG_DIR/typecheck-raw.log" failed=()
  : > "$raw"
  # One package at a time so a failure in one still reports every other package's errors.
  for package in "${packages[@]}"; do
    echo "== typecheck $package"
    vp run --filter "$package" typecheck 2>&1 | tee -a "$raw"
    (( PIPESTATUS[0] == 0 )) || failed+=("$package")
  done
  if (( ${#failed[@]} > 0 )); then
    # Effect's suggestions bury the errors, and readers of the log often see only its tail.
    printf 'Typecheck failed in: %s\n' "${failed[*]}"
    grep -E "error TS" "$raw" || true
    return 1
  fi
}

check_tests() {
  # Fork tests, plus upstream's tests for every upstream file the fork edits: an upstream
  # change can break the fork's edit there without any merge conflict. The diff is against
  # the working tree, so it holds mid-merge and before the repair is committed.
  local tests
  mapfile -t tests < <(
    {
      find apps packages -path '*/node_modules' -prune -o -type f \
        \( -name '*.test.ts' -o -name '*.test.tsx' \) \
        \( -path '*/agy/*' -o -path '*/toolkits/swarm/*' -o -path '*/components/swarm/*' \
           -o -iname '*agy*' -o -iname '*swarm*' \) -print
      git diff --name-only upstream/main -- apps packages | grep -E '\.tsx?$' |
        while read -r file; do
          [[ -f "$file" ]] || continue
          case "$file" in *.test.ts | *.test.tsx) echo "$file"; continue ;; esac
          for candidate in "${file%.*}.test.ts" "${file%.*}.test.tsx" "${file%.*}.browser.test.tsx"; do
            if [[ -f "$candidate" ]]; then echo "$candidate"; fi
          done
        done
    } | sort -u
  )
  echo "Fork tests: ${#tests[@]}"
  if (( ${#tests[@]} == 0 )); then return 0; fi
  printf '  %s\n' "${tests[@]}"
  # Browser-driving server tests (R3 Code's preview work) need Chromium, which runners lack.
  if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
    node apps/server/node_modules/playwright-core/cli.js install --with-deps --only-shell chromium ||
      return 1
  fi
  vp test run --passWithNoTests "${tests[@]}"
}

run_check() {
  local name="$1" log="$LOG_DIR/check-$1.log"
  [[ -n "${GITHUB_ACTIONS:-}" ]] && echo "::group::$name"
  "check_$name" 2>&1 | tee "$log"
  local status=${PIPESTATUS[0]}
  [[ -n "${GITHUB_ACTIONS:-}" ]] && echo "::endgroup::"
  return "$status"
}

check() {
  local target="${1:-all}" failed=()
  case "$target" in
    hooks | brand | typecheck | tests) run_check "$target"; return ;;
    all) ;;
    *) usage ;;
  esac
  rm -f "$LOG_DIR/failed-checks"
  for name in hooks brand typecheck tests; do
    run_check "$name" || failed+=("$name")
  done
  if (( ${#failed[@]} > 0 )); then
    printf '%s\n' "${failed[@]}" > "$LOG_DIR/failed-checks"
    echo "check-${failed[0]}.log" > "$LOG_DIR/failure-log"
    echo "Failed checks: ${failed[*]}"
    return 1
  fi
  echo "All sync checks passed."
}

usage() {
  echo "Usage: bash scripts/agy/sync.sh merge <upstream-ref> | merge-r3 <r3-ref> | regen | check [all|hooks|brand|typecheck|tests]" >&2
  exit 2
}

case "${1:-}" in
  merge) [[ -n "${2:-}" ]] || usage; merge "$2" ;;
  merge-r3) [[ -n "${2:-}" ]] || usage; merge_r3 "$2" ;;
  accept) [[ -n "${3:-}" ]] || usage; accept "$2" "$3" ;;
  regen) regen ;;
  check) check "${2:-all}" ;;
  *) usage ;;
esac
