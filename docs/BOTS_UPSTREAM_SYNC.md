# T3 Bots upstream sync and compatibility gate

T3 Bots is a layered fork of vanilla T3 Code, not a divergent rewrite. The feature lives in 41 Bots-owned files across `apps/server/src/bots`, `apps/server/src/mcp/toolkits/bots`, `apps/web/src/components/bots`, the Bots contracts/client state, and the desktop flavor wiring. Bot records, inbox items, handoffs, memory, playbooks, and router cursors belong in the dedicated `bots.sqlite` database. Vanilla server persistence, `infra/relay`, and orchestration protocol v2 stay untouched.

The intentional seam is small: RPC/schema additions, server service and websocket registration, orchestration launch/event hooks, the sidebar entry point, scheduled-task ownership, and the `bots` desktop flavor. Treat every other upstream file as owned by `pingdotgg/t3code` unless there is no alternative.

## Daily sync workflow

One time, make sure the upstream remote exists:

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git 2>/dev/null || true
```

Check what Nightly would do without changing the working tree:

```sh
vp run sync:upstream --check
```

Apply a clean upstream sync:

```sh
vp run sync:upstream --apply
```

Then verify the complete compatibility surface:

```sh
vp run bots:compat
```

`--check` is the default. It fetches `upstream/main`, reports commits ahead/behind, and uses `git merge-tree --write-tree` in memory to classify conflicts before touching the checkout. Use `--no-fetch` for a fully local read-only check:

```sh
vp run sync:upstream --check --no-fetch
```

Vite+ also accepts npm-style argument separation, so `vp run sync:upstream -- --check --no-fetch` is equivalent.

### Reading the check report

The checker separates two very different kinds of conflicts:

- **Auto-regenerable generated files:** `apps/web/src/i18n/translations/*.json` and `apps/web/src/routeTree.gen.ts`.
- **Real seam conflicts:** everything else, especially files such as `Sidebar.tsx`, websocket registration, or orchestrator wiring.

Generated conflicts are noise. Do not resolve them by hand. Seam conflicts are the exact files that need human or agent attention. `--check` exits nonzero when real seam conflicts exist; a clean report or generated-only conflicts exit zero.

### What `--apply` does

`--apply` first refuses to run unless the working tree is completely clean and no merge is already open. It then:

1. Merges `upstream/main` with `--no-commit`.
2. Takes upstream's version of conflicted translation JSONs and `routeTree.gen.ts`.
3. Stages those generated files.
4. If real seam conflicts remain, prints only those file paths and stops with the merge open.
5. If no real seam conflicts remain, runs `vp run --filter @t3tools/web i18n:generate` and `vp run --filter @t3tools/web build`, stages regenerated artifacts, and runs `vp run bots:compat`.
6. Prints the exact commit and desktop rebuild commands when the gate passes.

If seam conflicts remain, resolve only the listed seam files. The generated files have already been taken from upstream. Finish the merge with:

```sh
git add <resolved-seam-files>
vp run --filter @t3tools/web i18n:generate
vp run --filter @t3tools/web build
git add -- apps/web/src/i18n/translations apps/web/src/routeTree.gen.ts
vp run bots:compat
git commit --no-edit
```

Do not commit a merge while `bots:compat` is failing.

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
- `git diff upstream/main -- infra/relay` is empty, falling back to `main` when the upstream ref is unavailable.
- `git diff main -- apps/server/src/persistence/` is empty. A non-empty persistence diff is currently a transitional `WARN` while the dedicated `bots.sqlite` extraction is completed; it becomes a passing check once that diff is empty.
- `vp run typecheck` in full mode.
- `vp run knip:check` and `vp run i18n:check`.
- The Bots, protocol, preview, desktop flavor, scheduled-task, and agent-context-budget test suite.

`WARN` does not fail the gate. `FAIL` does. In `--json` mode the report includes each check's status, detail, command, exit information, and a bounded output tail.

## Rebuilding `T3 Bots.app`

Build the local macOS DMG with the Bots flavor:

```sh
vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 --flavor bots
```

Unsigned local artifacts are written under `release/`, normally as `T3-Bots-<version>-arm64.dmg`.

### Keep macOS permissions across rebuilds

macOS permission grants follow the app's stable code-signing identity. An ad hoc or changing signature makes permissions such as accessibility, screen recording, or browser control get re-requested after rebuilds. For local builds, create one persistent self-signed identity:

1. Open **Keychain Access**.
2. Choose **Keychain Access → Certificate Assistant → Create a Certificate…**.
3. Use exactly the name `T3 Bots Local Code Signing`.
4. Choose **Identity Type: Self-Signed Root** and **Certificate Type: Code Signing**.
5. Create it in the login keychain. Leave trust settings at their defaults; this certificate is for local code signing, not distribution.
6. Build with that identity once:

   ```sh
   CSC_NAME="T3 Bots Local Code Signing" \
     vp run dist:desktop:artifact --platform mac --target dmg --arch arm64 --flavor bots --signed
   ```

7. If macOS asks for keychain access during signing, choose **Always Allow**.

Keep using the same certificate and the same bundle identifier (`com.rohit3a.t3bots`) for later rebuilds. This does not notarize the app and is not a substitute for an Apple Developer certificate when distributing to other machines; it only gives local rebuilds a stable TCC identity.

## Automated Upstream Sync Bot recipe

T3 Bots can run the read/check/apply loop on a daily schedule inside the app:

1. Open the `t3code` project in T3 Bots on the `feat/bots-v1` branch.
2. Create a bot named **Upstream Sync** and choose a preferred model.
3. Add a memory or playbook entry with these operating rules:

   ```md
   You are the Upstream Sync Bot for the T3 Bots branch.

   Every run:

   1. Run `vp run sync:upstream --check`.
   2. If the branch is not behind upstream/main, report that no sync is needed and stop.
   3. If the merge is clean or only generated files conflict, run `vp run sync:upstream --apply`.
   4. If real seam conflicts are reported, do not edit generated translation JSONs or routeTree.gen.ts. Report the exact seam files and stop for a human.
   5. If apply succeeds, run `vp run bots:compat --json` and summarize the JSON result.
   6. Never commit, push, force-push, discard user work, or run `git clean`. `--apply` already refuses a dirty tree; treat that refusal as a stop condition.
   ```

4. In the bot's **Schedules** tab, create a schedule such as **Daily upstream sync**.
5. Choose the `t3code` project, trigger type **Fixed time**, a local time such as `06:30`, and leave all weekdays selected so it runs daily.
6. Use the playbook text as the prompt, save, and use **Run Now** once to validate the routine.

The expected unattended outcome is a report-only result when no sync is needed, a ready-to-commit merge when upstream applies cleanly, or a precise seam-conflict handoff when human attention is required. The bot should never hide a dirty-tree refusal or resolve a real seam conflict silently.
