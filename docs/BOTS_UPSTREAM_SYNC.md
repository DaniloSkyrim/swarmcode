# R3 Code upstream sync and compatibility gate

R3 Code is a layered fork of vanilla T3 Code, not a divergent rewrite. The Bots feature lives in Bots-owned files across `apps/server/src/bots`, `apps/server/src/mcp/toolkits/bots`, `apps/web/src/components/bots`, the Bots contracts/client state, and the desktop flavor wiring. Bot records, inbox items, handoffs, memory, playbooks, and router cursors belong in the dedicated `bots.sqlite` database. Vanilla server persistence, `infra/relay`, and orchestration protocol v2 stay untouched.

The intentional seam is small: RPC/schema additions, server service and websocket registration, orchestration launch/event hooks, the sidebar entry point, scheduled-task ownership, browser upgrades, and the `r3` desktop flavor. Treat every other upstream file as owned by `pingdotgg/t3code` unless there is no alternative.

## Release channels

R3 Code tracks the **official T3 Code GitHub Releases** of `pingdotgg/t3code`, not raw `main`:

| Channel             | Tracks                                                                                                 | Example tag                     |
| ------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------- |
| `nightly` (default) | Newest `v<semver>-nightly.<YYYYMMDD>.<build>` tag, or a stable `vX.Y.Z` release when that one is newer | `v0.1.14-nightly.20261127.5359` |
| `stable`            | Newest `vX.Y.Z` release with no prerelease suffix                                                      | `v0.1.13`                       |
| `main`              | Raw `upstream/main` (unreleased; only when explicitly requested)                                       | `upstream/main`                 |

Ordering is semantic: `v0.1.14-nightly.20261127.5359` > `v0.1.14-nightly.20261127.5345` > `v0.1.13` > `v0.1.13-nightly.*` > `v0.1.12`. A stable release outranks the nightlies of the same version. Non-desktop and legacy tags are ignored: `android-beta-*`, `mobile-*-build/*`, `nightly-v…` aliases, `update-feed`, and `-preview`/`-alpha`/other prerelease tags.

Pick a specific release with `--tag`, which overrides `--channel`:

```sh
vp run sync:upstream --check --tag v0.1.14-nightly.20261127.5359
vp run sync:upstream --check --tag v0.1.13
```

## Daily sync workflow

One time, make sure the upstream remote exists:

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git 2>/dev/null || true
```

Check the latest release on a channel without changing the working tree:

```sh
vp run sync:upstream --check                    # nightly (default)
vp run sync:upstream --check --channel stable
vp run sync:upstream --check --channel main     # raw upstream/main
```

Apply it:

```sh
vp run sync:upstream --apply --channel nightly
```

Then verify the complete compatibility surface:

```sh
vp run bots:compat
```

`--check` is the default mode. With `--fetch` (the default) it runs `git fetch upstream main` and `git fetch upstream --tags` so local tag refs are fresh, resolves the target release tag, and reports:

- the channel and target ref,
- the **current** release: the newest official tag on that channel already merged into `HEAD` (`git tag --merged HEAD`),
- the official GitHub release summary (name, publish time, URL, headline, highlight bullets) via `gh release view <tag> -R pingdotgg/t3code` — best effort, silently skipped when `gh` is missing, unauthenticated, offline, or slower than 15 seconds,
- commits ahead/behind, and `already synced` when the target is fully merged (`behind === 0`),
- an in-memory `git merge-tree --write-tree` conflict classification.

Use `--no-fetch` for a fully local, offline check (it also skips the release notes), and `--no-release-notes` to skip only the `gh` lookup:

```sh
vp run sync:upstream --check --no-fetch
```

Vite+ also accepts npm-style argument separation, so `vp run sync:upstream -- --check --no-fetch` is equivalent.

### Reading the check report

```text
Upstream sync check
  channel: nightly (official pingdotgg/t3code Nightly + Stable releases)
  upstream: v0.1.14-nightly.20261127.5359 (fetched)
  current: v0.1.13
  release: T3 Code Nightly 0.1.14-nightly.20261127.5359 (f513ffe6f9a5) · published 2026-11-27T21:21:19Z
    https://github.com/pingdotgg/t3code/releases/tag/v0.1.14-nightly.20261127.5359
    v0.1.14-nightly.20261127.5359 · 83 changes from 16 contributors
    • Physical devices. Use enrolled phones and tablets from Simlock pools in the Device panel.
    …
  commits: 17 ahead, 284 behind
  merge: 14 conflicting file(s)
  auto-regenerable generated conflicts: 10
  real seam conflicts: 4
```

The checker separates two very different kinds of conflicts:

- **Auto-regenerable generated files:** `apps/web/src/i18n/translations/*.json` and `apps/web/src/routeTree.gen.ts`.
- **Real seam conflicts:** everything else, especially files such as `server.ts`, `ServerBrowser.ts`, `agentContextBudget.json`, `Sidebar.tsx`, websocket registration, or orchestrator wiring.

Generated conflicts are noise. Do not resolve them by hand. Seam conflicts are the exact files that need resolving. `--check` exits nonzero when real seam conflicts exist; a clean report, an already-synced report, or generated-only conflicts exit zero.

### What `--apply` does

`--apply` first refuses to run unless the working tree is completely clean and no merge is already open. It then:

1. Fetches upstream (unless `--no-fetch`) and resolves the target tag for the channel or `--tag`.
2. Stops with "already up to date" when the target release is already merged.
3. Merges the release tag with `--no-commit --no-ff` and a `Merge T3 Code <tag> into R3 Code (…)` message.
4. Takes upstream's version of conflicted translation JSONs and `routeTree.gen.ts`, and stages them.
5. If real seam conflicts remain, prints only those file paths and stops with the merge open.
6. If no real seam conflicts remain, runs `vp run --filter @t3tools/web i18n:generate` and `vp run --filter @t3tools/web build`, stages regenerated artifacts, and runs `vp run bots:compat`.
7. Prints the exact commit and R3 Code rebuild commands when the gate passes.

Before `--apply`, keep a safety ref so the sync is fully reversible:

```sh
git branch -f backup/pre-sync-<tag> HEAD
```

If seam conflicts remain, resolve only the listed seam files — keep upstream's new features and fixes, and keep R3 Code's branding, Bots service/RPC/UI wiring, and browser upgrades. The generated files have already been taken from upstream. Finish the merge with:

```sh
git add <resolved-seam-files>
vp run --filter @t3tools/web i18n:generate
vp run --filter @t3tools/web build
git add -- apps/web/src/i18n/translations apps/web/src/routeTree.gen.ts
vp run bots:compat
git commit --no-edit
```

Do not commit a merge while `bots:compat` is failing. To back out an open merge, use `git merge --abort`; to back out a committed sync, return to the `backup/pre-sync-<tag>` ref.

## Compatibility gate

Run the full gate after every upstream sync and after every Bots change:

```sh
vp run bots:compat
```

Useful variants:

```sh
vp run bots:compat --fast   # skip the full workspace typecheck
vp run bots:compat --json   # machine-readable report for automation
```

The gate checks:

- `ORCHESTRATION_PROTOCOL_VERSION = 2` in `packages/contracts/src/environment.ts`.
- `infra/relay` has no changes since the common base with `upstream/main` (or `main` if the upstream ref is unavailable). An upstream merge in progress counts toward that base.
- `git diff main -- apps/server/src/persistence/` is empty. A non-empty persistence diff is currently a transitional `WARN` while the dedicated `bots.sqlite` extraction is completed; it becomes a passing check once that diff is empty.
- `vp run typecheck` in full mode.
- `vp run knip:check` and `vp run i18n:check`.
- The Bots, protocol, preview, desktop flavor, scheduled-task, and agent-context-budget test suite.

`WARN` does not fail the gate. `FAIL` does. In `--json` mode the report includes each check's status, detail, command, exit information, and a bounded output tail.

## Rebuilding `R3 Code.app`

Build the isolated arm64 macOS DMG with the R3 flavor (`--flavor bots` remains a backwards-compatible alias):

```sh
T3CODE_DESKTOP_OUTPUT_DIR=/tmp/r3-code-dist TMPDIR=/tmp \
  vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 --flavor r3
hdiutil verify /tmp/r3-code-dist/R3-Code-<version>-arm64.dmg
```

The artifact is `/tmp/r3-code-dist/R3-Code-<version>-arm64.dmg`. Install it into `/Applications/R3 Code.app` only. Never touch the official `/Applications/T3 Code (Nightly).app`, its `127.0.0.1:3773` server, or `~/.t3/userdata`; R3 Code keeps its state in `~/.r3-code/userdata`.

### Keep macOS permissions across rebuilds

macOS permission grants follow the app's stable code-signing identity. An ad hoc or changing signature makes permissions such as accessibility, screen recording, or browser control get re-requested after rebuilds. For local builds, create one persistent self-signed identity:

1. Open **Keychain Access**.
2. Choose **Keychain Access → Certificate Assistant → Create a Certificate…**.
3. Name it, for example, `R3 Code Local Code Signing` (an existing `T3 Bots Local Code Signing` identity works too; `CSC_NAME` just has to match).
4. Choose **Identity Type: Self-Signed Root** and **Certificate Type: Code Signing**.
5. Create it in the login keychain. Leave trust settings at their defaults; this certificate is for local code signing, not distribution.
6. Build with that identity once:

   ```sh
   CSC_NAME="R3 Code Local Code Signing" T3CODE_DESKTOP_OUTPUT_DIR=/tmp/r3-code-dist \
     vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 --flavor r3 --signed
   ```

7. If macOS asks for keychain access during signing, choose **Always Allow**.

Keep using the same certificate and the same bundle identifier (`com.rohit3a.r3code`) for later rebuilds. This does not notarize the app and is not a substitute for an Apple Developer certificate when distributing to other machines; it only gives local rebuilds a stable TCC identity.

## The `@upstream-sync` bot

R3 Code ships a live **@upstream-sync** bot (the R3 Code Release Updater) that runs this whole loop end to end instead of stopping at a report:

1. `vp run sync:upstream --check --channel <channel>` — stop if already synced.
2. Require a clean tree, then `git branch -f backup/pre-sync-<tag> HEAD`.
3. `vp run sync:upstream --apply --channel <channel>` (or `--tag <tag>`).
4. Resolve real seam conflicts itself, preserving upstream changes and R3 Code's Bots/branding/browser wiring.
5. Regenerate i18n, build web, and run `vp run bots:compat`; fix regressions until it passes.
6. Commit the merge locally on `feat/bots-v1` (never force-push; push only on request).
7. Rebuild `/tmp/r3-code-dist/R3-Code-*-arm64.dmg`, `hdiutil verify` it, and report the merged tag, changelog highlights, resolved conflicts, gate status, and DMG path.

Its active channel defaults to `nightly` and is persisted in the bot's `MEMORY.md`; say "switch to stable" or "use nightly" to change it. It never runs `git reset --hard` or `git clean`, never discards uncommitted work, and never touches the official T3 Code app or `~/.t3`.

To schedule it, open the bot's **Schedules** tab, create a **Fixed time** schedule (for example `06:30`, all weekdays) on the `t3code` project, use the **Update R3 Code to Latest Release** playbook as the prompt, and use **Run Now** once to validate it.
