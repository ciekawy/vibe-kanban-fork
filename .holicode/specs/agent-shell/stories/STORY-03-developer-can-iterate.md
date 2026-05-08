# STORY-03 — Developer can iterate on the shell itself

| Field | Value |
|---|---|
| Issue | (created in Phase 5; sub-issue of VIB-98) |
| Parent Epic | VIB-98 |
| Status | active |
| Priority | medium |

## User Story

As the sole maintainer of the agent-shell POC, I want a fast dev loop, an
offline E2E test, and a clear runbook for comparing agent-shell with VK on
the same `claude` session, so that I can validate the POC and iterate
without external dependencies.

## Acceptance Criteria (Given / When / Then)

### Scenario 1: Dev loop reload time
**GIVEN** the developer has run `bun run dev` (or `pnpm run dev`) at
`experiments/agent-shell/`
**WHEN** the developer saves a backend `.ts` file (e.g.,
`server/parser.ts`) followed by a frontend `.tsx` file (e.g.,
`web/components/MessageList.tsx`)
**THEN** each side reloads within ≤ 2s and the browser shows the new code
without manual refresh.

### Scenario 2: Backend reload preserves the SSE stream where possible
**GIVEN** an active session with an open SSE stream
**WHEN** the developer saves a backend file that triggers a reload
**THEN** either (a) the SSE stream is preserved and emits a `Custom { name:
"backend_reloaded" }` event, or (b) the stream is cleanly closed with a
`RunError { message: "backend_reloaded" }` event, depending on which is
simpler to implement; both are acceptable as long as the frontend can detect
and recover. (Note: Bun's `--hot` mode may break in-flight streams; this is
acceptable.)

### Scenario 3: Playwright E2E (offline, no real claude)
**GIVEN** an environment variable `AGENT_SHELL_MOCK_FIXTURE` is set to a
checked-in fixture path (e.g.,
`experiments/agent-shell/test/fixtures/turn-with-tool.jsonl`)
**WHEN** the developer runs `bunx playwright test` (or `pnpm exec playwright
test`) at `experiments/agent-shell/`
**THEN** the test:
1. Starts the backend bound to a free port with the fixture mock active.
2. Opens the frontend in a Chromium page.
3. Drives a synthetic user message ("hello") into the composer and clicks
   Send.
4. Asserts that within 5s the rendered DOM contains the expected user
   text, expected assistant text, an expected tool placeholder, and that
   the conversation reaches a "complete" state.
5. Asserts that no console errors were logged in the page.

### Scenario 4: Side-by-side runbook with VK
**GIVEN** VK is running on `http://localhost:5173` (default upstream dev
port) and agent-shell is running on `http://localhost:5180`
**WHEN** the developer follows the steps in
`experiments/agent-shell/docs/side-by-side.md`
**THEN** within ≤ 5 minutes the developer can:
1. Pick a Claude Code session (model, CWD).
2. Send the same first user message into both shells.
3. Observe the same assistant response rendered in both UIs.
4. Make a subjective parity assessment ("equivalent / agent-shell better /
   VK better") on at least: text streaming smoothness, thinking
   collapsibility, tool-card legibility, cancel responsiveness.

### Scenario 5: Code budget verification
**GIVEN** the v0.1 implementation is complete (T1–T8 merged)
**WHEN** the developer runs `cloc experiments/agent-shell --include-lang=TypeScript,TSX`
(or equivalent)
**THEN** the reported TypeScript+TSX SLOC (excluding `node_modules`,
generated files, and fixtures) is in the range **500–2000**. (T8 documents
the exact `cloc` invocation used.)

### Scenario 6: Documentation completeness
**GIVEN** the v0.1 implementation is complete
**WHEN** a new developer reads `experiments/agent-shell/README.md` and
`experiments/agent-shell/docs/`
**THEN** they can: install Bun, install dependencies, start dev mode, run
the E2E test, and follow the side-by-side runbook — without reading source
code.

## Components

- `experiments/agent-shell/package.json` — root package + dev scripts
- `experiments/agent-shell/test/e2e/*.spec.ts` — Playwright tests
- `experiments/agent-shell/test/fixtures/*.jsonl` — fixture stream-json
- `experiments/agent-shell/docs/side-by-side.md` — runbook
- `experiments/agent-shell/README.md` — onboarding doc (already exists,
  T8 expands it)

## Tasks

- T1 — Workspace setup
- T7 — E2E test with fixture
- T8 — Documentation / side-by-side runbook

## Notes / Test Hooks

- The fixture format is a checked-in JSONL exactly as `claude
  --output-format=stream-json` would emit — produced once via `claude
  --print --output-format=stream-json --verbose --dangerously-skip-permissions
  "<prompt>" > fixture.jsonl` and trimmed/sanitized of secrets and
  machine-specific paths. T7 documents the regeneration procedure.
- The `cloc` figure is reported in the T8 runbook for transparency; if the
  implementation overshoots 2000 SLOC, the gap is called out and either
  justified or flagged for follow-up simplification.
