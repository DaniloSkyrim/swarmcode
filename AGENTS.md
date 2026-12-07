# T3 Code

Keep systems small and obvious; fight scope creep and honor the developer's intent.

## Safety guardrails

- Never kill processes by pattern (`pkill -f`, `pgrep | kill`). Kill only PIDs you spawned or verified port owners in this worktree.
- Never write to, clean up, or start a server against `~/.t3/userdata` (the live install).
- Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev (Vite proxies single-origin).

## Commands & workflow

- Iterate with `vp test run <files>`, `vp lint <files>`, and `vp run --filter <pkg> typecheck`.
- Before pushing, run `vp run check:changed`. Do not run repo-wide checks (`vp check`, `vp run -r test`, `vp run -r typecheck`) unless asked.
- Never open a PR unless asked. Put extra `git worktree add` checkouts beside this repo, not in `/tmp`, and remove them when done. Do not commit scratch plans or PR-only screenshots.
- Follow existing code, types, and lint rules in the files you touch.
