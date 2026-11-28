# Updating R3 Code

R3 Code uses official T3 Code release tags as merge targets. Its Electron updater stays disabled. The local updater builds the fork with the R3 bundle identifier and URL scheme.

## Commands

Run these from the R3 fork with the repository’s pinned Node and pnpm versions.

| Task                                                   | Command                                                                                                          |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Check upstream and publish release notes to the banner | `node scripts/r3-update.ts --check`                                                                              |
| Prepare a nightly update                               | `node scripts/r3-update.ts --dry-run --channel nightly`                                                          |
| Prepare a specific release                             | `node scripts/r3-update.ts --dry-run --tag v0.1.14-nightly.20261127.5359`                                        |
| Install after preparation                              | `node scripts/r3-update.ts --yes --tag v0.1.14-nightly.20261127.5359`                                            |
| Reuse a DMG built from that sync commit                | `node scripts/r3-update.ts --yes --tag v0.1.14-nightly.20261127.5359 --skip-build /absolute/path/to/R3-Code.dmg` |
| Restore the previous version                           | `node scripts/r3-update.ts --rollback`                                                                           |
| Restore a particular backup                            | `node scripts/r3-update.ts --rollback "$HOME/.r3-code/backups/<backup-directory>"`                               |
| Read updater status                                    | `node scripts/r3-update.ts --status`                                                                             |

Nightly follows official stable releases and nightly builds. Use `--channel stable` to evaluate only stable tags. An explicit tag lets you rebuild the same version to bring in fork changes. To replace a legacy build that lacks the run-admission guard, close R3 Code normally after its work finishes, then start the installation. The first successful install enables the banner on the local R3 desktop. The banner uses the installed release’s sync worktree to start later updates, so switching branches in your regular checkout does not affect it.

The updater merges in `~/.r3-code/update-worktrees/<tag>` on `sync/<tag>`. If a merge stops, read the worktree path and conflicts in the status report. Resolve conflicts and commit there, then rerun the same dry run. Build outputs live under `/tmp/r3-code-dist/`. An artifact from a successful dry run is reused for the same commit and smoke-tested again. Add `--push` to fast-forward and push `feat/bots-v1` after health verification. Check that branch out elsewhere only after the fast-forward.

The install command returns after submitting a launchd job. See `~/.r3-code/update.log` and `~/.r3-code/userdata/update-status.json` for the result. The job reads the port from the R3 server runtime record, verifies the process and version, and waits for threads, provider work, approvals, and handoffs to settle. Backups are retained in `~/.r3-code/backups/`. A failed startup restores both databases. A manual restore also restores the state database when migration code or the recorded schema changed, so work created after that backup can be lost.

## Keep the same signing identity

On the Mac that builds R3, run `bash scripts/r3-signing-setup.sh` once. It creates **R3 Code Local Signing** with a code-signing extended key usage, imports the certificate and key into the login keychain, and sets user-domain trust for code signing. Approve the keychain or user-trust prompt when macOS asks. Keep the certificate and private key to preserve the app’s identity across builds.

Set `R3_CODESIGN_IDENTITY="R3 Code Local Signing"` when running the updater or building an R3 artifact directly. The updater remembers the name for banner-initiated builds. An unset identity results in an ad hoc signature. Local signing supports local permission continuity. Distribution to other Macs requires the appropriate Apple signing and notarization.

## Refresh the upstream-sync bot

With R3 Code closed, run `node scripts/r3-migrate-upstream-sync.ts --apply`. The migration refreshes the existing `@upstream-sync` identity and playbook and updates linked schedules that still use the old updater commands. It preserves the bot’s other playbooks and memory. It is safe to rerun.

The daily schedule checks for an official release, prepares it in the sync worktree, and reports **ready to install** once the gates pass. Select **Install** in the banner. To explicitly opt in to bot-initiated installation, set `"autoInstall": true` in `~/.r3-code/update-config.json` after the first installation. The default is `false`.
