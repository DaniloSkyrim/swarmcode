# Testing

Mechanical test hygiene (no timeouts/unreasoned skips, no real-time waits/polling/wall-clock, no frame waits, no manual Effect runtimes, no DOM test envs, disposable `await using screen = await render(...)`, no lifecycle hooks in browser tests, `retry: 0`) is enforced by `oxlint-plugin-t3code` and `vite.config.ts`.

## What to test & keep bar

- **Proof is not a permanent test.** Record proof in PR Verification; delete temporary proof tests unless they clear the keep bar. Zero new tests is valid for narrow fixes.
- **Keep bar:** Commit a new test only when **(1)** it catches a realistic regression missed by TypeScript, schemas, lint, and existing tests, **and (2)** normal users would hit it (hotfix-worthy) or it guards a high-consequence area (security/permissions/secrets, data loss/corruption, stuck/lost runs, protocol correctness, migrations, git/worktree safety, perf/budget guards).
- **Leave out:** type/schema guarantees, trivial logic, mock-call mirrors, callback wiring, static markup props, exotic edges with harmless outcomes, UI polish/copy/focus/scroll-hide tweaks, dev/CI tooling scripts, and redundant `.each` rows on the same branch.
- **Extend before you add** at the lowest layer that fails on `main`. Almost never add a new standalone test file for a single bug fix (especially `*.browser.test.*`). Put pure logic in `*.logic.test.ts` rather than a browser test.
- **In review:** A reviewer asking for a test must name the realistic regression and why existing checks miss it; flag low-signal tests with the concrete fix (delete, fold into table, lower layer, extract logic).

## Async draining & browser tests

- Drain side effects deterministically (`OrchestrationEffectWorkerV2.drain`, persisted event, `Deferred`, or `TestClock.adjust`). Use `it.live` only for real subprocess/network fixtures.
- `vi.mock` factories must not spread real modules that pull in Shiki or diff workers.
- In browser tests, acquire post-mount resources (fake timers, spies) after `render(...)` so disposal runs before unmount; pass `router: false` only with a one-line comment explaining why; reset shared mock state via a `setup()` call inside each test.
- For real-app proof scenarios (`scripts/scenarios/*.e2e.ts`), keep one test per file, never call `agent.act`/`agent.assert`, and run `vp run scenarios:prove <file> --base main`.
