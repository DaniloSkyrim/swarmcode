# Updating R3 Code

R3 Code uses official T3 Code release tags as merge targets. Developer ID builds check for updates through the standard desktop updater, using the public [R3 Code Releases](https://github.com/rohit3a/r3-code-releases) feed. The local merge updater is available on a maintainer's local build when `~/.r3-code/update-config.json` exists.

## Signed releases

Initialize the public `rohit3a/r3-code-releases` repository with a default branch. The GitHub release tags in this repository point at that branch. The draft notes record the app's exact source commit in the R3 fork. Keep released source commits reachable on the fork, and use a checkout containing the last released source and the release tooling when preparing a new sync.

| Track   | Example tag                          | GitHub release                 | Update manifest   |
| ------- | ------------------------------------ | ------------------------------ | ----------------- |
| Nightly | `v0.1.14-nightly.20261127.5359.r3.1` | Prerelease                     | `nightly-mac.yml` |
| Stable  | `v0.1.14-r3.1`                       | Regular release, marked Latest | `latest-mac.yml`  |

Start at revision `1` for each upstream tag and increment the final number for R3-only fixes. Nightly retains `nightly` as its first SemVer prerelease identifier. The stable feed uses GitHub's Latest regular release. Separate tracks retain the standard desktop migration checks for switching tracks.

Use Node 26.13.1, pnpm, the macOS build tools, and an authenticated GitHub CLI with release access. Inject the following into the build command environment through your secret provider.

- `APPLE_CERTIFICATE` is the base64 Developer ID Application PKCS#12 for team `BHAM5T9649`.
- `APPLE_CERTIFICATE_PASSWORD` is its password.
- `ASC_KEY_ID` and `ASC_ISSUER_ID` identify the App Store Connect team API key.
- `ASC_PRIVATE_KEY` contains the .p8 text. The script removes its temporary key file when the build finishes.

Run `node scripts/r3-update.ts --dry-run --for-release --tag v0.1.14-nightly.20261127.5359` from the intended release source. When it reaches `ready`, use its reported worktree. Choose a new output directory with an existing parent.

```sh
node scripts/r3-release.ts \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --worktree "$HOME/.r3-code/update-worktrees/v0.1.14-nightly.20261127.5359" \
  --ready-status "$HOME/.r3-code/userdata/update-status.json" \
  --output-dir /tmp/r3-signed-0.1.14-nightly-r3.1 \
  --dry-run
```

The command verifies the signed and stapled DMG and the app inside the update ZIP, then saves the asset inventory. It contacts Apple's notarization service during the dry run. For a fix on the same upstream base, replace the worktree and status arguments with `--commit <verified-source-sha>`, run the changed-code checks on that source beforehand, and increment the R3 revision. Use a fresh output directory for a new build.

Use the verified output to make a draft. The two GitHub steps use GitHub CLI authentication and require no Apple credentials.

```sh
node scripts/r3-release.ts --draft \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --output-dir /tmp/r3-signed-0.1.14-nightly-r3.1

node scripts/r3-release.ts --publish \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --output-dir /tmp/r3-signed-0.1.14-nightly-r3.1
```

Run `--publish` after approving the exact draft. Omitting all three mode flags builds and creates a draft in one command. Keep the verified output through approval so the publisher can match it to the uploaded assets.

Install the first Developer ID DMG manually over the existing R3 Code app. The bundle ID remains `com.rohit3a.r3code` and the data stays in `~/.r3-code`. macOS prompts again on first access to protected folders after the signing identity changes. Later updates signed by the same team retain those grants.

## Local maintainer updater

### Commands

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

### Keep the same signing identity

On the Mac that builds R3, run `bash scripts/r3-signing-setup.sh` once. It creates **R3 Code Local Signing** with a code-signing extended key usage, imports the certificate and key into the login keychain, and sets user-domain trust for code signing. Approve the keychain or user-trust prompt when macOS asks. Keep the certificate and private key to preserve the app’s identity across builds.

Set `R3_CODESIGN_IDENTITY="R3 Code Local Signing"` when running the updater or building an R3 artifact directly. The updater remembers the name for banner-initiated builds. An unset identity results in an ad hoc signature. Local signing supports local permission continuity. Distribution to other Macs requires the appropriate Apple signing and notarization.

## Refresh the upstream-sync bot

With R3 Code closed, run `node scripts/r3-migrate-upstream-sync.ts --apply`. The migration refreshes the existing `@upstream-sync` identity and playbook and updates linked schedules that still use the old updater commands. It preserves the bot’s other playbooks and memory. It is safe to rerun.

The scheduled bot checks its configured upstream track, prepares the sync, and drafts the signed R3 release. It asks for approval before publishing. Use the bot’s **Release an R3 Code Fix** playbook for a fork-only revision.
