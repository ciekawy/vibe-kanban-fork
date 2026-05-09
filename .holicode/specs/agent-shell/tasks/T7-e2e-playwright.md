# T7 — E2E Playwright with mocked stream-json fixture

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §11 |
| Story | STORY-03 (Scenario 3) |
| Type | functional |
| Size | S (1-2 days) |
| Status | active |
| Components | `experiments/agent-shell/test/{fixtures/turn-with-tool.jsonl,e2e/basic-turn.spec.ts}`, `playwright.config.ts` |

## Description

Add a deterministic, offline E2E test that exercises the full pipeline
(backend + frontend) using a checked-in fixture stream-json file in place
of a real `claude` invocation. Runs in CI and on the dev box without
network or Anthropic credentials.

## Files to Create

```
experiments/agent-shell/
├── playwright.config.ts
└── test/
    ├── fixtures/
    │   └── turn-with-tool.jsonl   (real claude output, sanitized; ≤ 50 lines)
    └── e2e/
        └── basic-turn.spec.ts
```

## Files to Modify

- `experiments/agent-shell/server/spawn.ts` — extend the
  `AGENT_SHELL_MOCK_FIXTURE` env handling (introduced in T2) so the spawn
  reads the fixture line-by-line with a small inter-line delay (default
  20ms; configurable via `AGENT_SHELL_MOCK_DELAY_MS`) and emits as if
  `claude` were producing them. The cancel path remains functional
  (interrupt the playback timer).
- `experiments/agent-shell/package.json` — add `test:e2e` script (already
  scaffolded in T1) pointing at Playwright; add a `pretest:e2e` script
  that ensures `bun install` and Playwright browsers are installed
  (`bunx playwright install chromium`).

## Implementation Steps

1. Generate the fixture: run a real `claude` call against a known prompt
   that exercises text + thinking + at least one tool call (e.g.,
   `Bash` listing files). Capture stdout to
   `test/fixtures/turn-with-tool.jsonl`. Sanitize machine paths and
   secrets; trim to a reasonable line count.
2. `playwright.config.ts`: `testDir: './test/e2e'`, `webServer: { command:
   'AGENT_SHELL_MOCK_FIXTURE=test/fixtures/turn-with-tool.jsonl bun run
   dev', url: 'http://localhost:5180', reuseExistingServer: !process.env.CI
   }`, single chromium project, base URL `http://localhost:5180`.
3. `basic-turn.spec.ts`:
   - Opens the page; waits for the composer.
   - Types "list files in /tmp" + clicks Send.
   - Asserts a user bubble with that text appears within 1s.
   - Asserts an assistant bubble appears and grows (snapshot at 2s).
   - Asserts a tool card with the expected tool name appears (e.g.,
     `Bash`).
   - Asserts the run completes (Stop becomes Send again) within 5s.
   - Asserts no console errors.
4. Add a `cancel` test variant: drive the same prompt; click Stop within
   500ms of seeing the first delta; assert the assistant message is
   marked incomplete and Stop becomes Send.
5. Add a `cloc`-based budget check (script, not strictly a test): emit
   a JSON summary of TS+TSX SLOC under `experiments/agent-shell/` and
   assert in the test that the figure is < 2200 (small headroom over
   the 2000 budget for non-blocking warnings; if exceeded, the test
   prints the figure and a remediation note but does not hard-fail —
   this becomes T8's gate).

## Acceptance Criteria

- [ ] `bun run check` passes.
- [ ] `bun run lint` passes.
- [ ] `bunx playwright install chromium` (one-time) succeeds.
- [ ] `bun run test:e2e` runs `basic-turn.spec.ts` end-to-end and
      reports green within ≤ 30s wall-clock.
- [ ] The fixture file contains realistic stream-json (matches the
      actual `claude` output shape verified in the spec phase).
- [ ] `AGENT_SHELL_MOCK_FIXTURE` mode emits AG-UI events identical to
      what the real claude path would produce for the same fixture.
- [ ] The cancel-test variant passes.
- [ ] No console errors during a clean run.

## Validation Commands

```bash
cd experiments/agent-shell
bun install
bunx playwright install chromium       # one-time
bun run test:e2e
```

## Notes

- Generate the fixture with: `claude --print --verbose --output-format=stream-json
  --include-partial-messages --dangerously-skip-permissions
  "list files in /tmp" > test/fixtures/turn-with-tool.jsonl`.
  Inspect for any leaked filenames or paths and sanitize.
- The mock spawn must close stdout cleanly after the last fixture line
  so the parser sees EOF and the `result` line is processed exactly as
  it would be in production.
- If Playwright complains about the auto-installed Chromium under Bun,
  fall back to `pnpm exec playwright test` — Bun is the runtime for the
  app under test, but Playwright itself can be invoked via either.

### Fixture pacing knob (`AGENT_SHELL_MOCK_DELAY_MS`)

`spawnFromFixture` takes an env-controlled per-line delay so an E2E test
can reliably issue `POST /cancel` mid-stream:

| `AGENT_SHELL_MOCK_DELAY_MS` | Behaviour |
|---|---|
| unset / `0` | Whole fixture emitted as one chunk (fast path; preserves the existing unit-test contract). |
| > `0` | Each line emitted with `delayMs` ms between, **and** `cancel()` aborts the active sleep so the playback halts immediately. |

The Playwright config sets `200` for the success webServer (17-line fixture × 200ms ≈ 3.4 s run — under the 5 s acceptance budget while leaving ~3 s of real cancel window). The error webServer leaves it at the default `0` (turn-error fixture finishes immediately so the recovery flow can start).

### Test isolation against single-session backend

The agent-shell backend keeps a single in-memory session; if a prior test left one alive, the next test's runtime POST returns 409 and adopts the existing id, replaying its `lastRunStarted` and flipping `isRunning=true` on mount. Each spec uses a `test.beforeEach` (`test/e2e/_helpers.ts → cleanBackend`) to DELETE any active session before navigating to `/`.

### Two webServers to cover both success and error paths

Playwright runs two `bun run dev` instances in parallel on disjoint port pairs (`5180/5181` for the success fixture, `5280/5281` for the error fixture). `mock-success` project covers `basic-turn` + `cancel`; `mock-error` covers `recovery` (which drives a turn that ends in `result.subtype: "error_during_execution"` so `App.tsx` shows the inline error and the New-session flow can be exercised end-to-end).

### Real-vs-optimistic assistant-bubble selector

`useExternalStoreRuntime` inserts an empty `__optimistic__…` placeholder assistant message whenever `isRunning && lastMsg.role !== 'assistant'`. The cancel test specifically asserts on the **real** assistant bubble (selector excludes `data-message-id^="__optimistic"`) so the run is genuinely cancelled mid-content rather than mid-init (where `setLastRunningAssistantStatus` would be a no-op and the `(cancelled)` annotation would never render).

### React.StrictMode 409 noise

Dev-mode `StrictMode` double-runs effects, so the runtime POSTs `/api/sessions` twice; the second POST gets 409 and the runtime adopts the existing id. The browser still logs the 409 to the console, which is expected dev-mode noise. The strict no-console-errors gate filters this exact pattern via `_helpers.ts → isExpected409Noise`.

## Out of Scope (T8)

- The side-by-side comparison runbook (T8).
- The hard `cloc` gate (T8).
