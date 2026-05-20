# Spike — Executor Picker UI (VIB-197)

**Status**: Decision recorded — shipped as session-start-only picker with
mid-session switch deferred to a follow-up. Live smoke validated against
`claude` + `agy`; `codex` + `opencode` surface as detected-but-not-yet-
dispatchable (siblings VIB-195 / VIB-196 still pending).

**Time-box**: 1h research, 2-3h implementation. Total under the 4h ceiling.

## Track 1 — Research findings

### 1. Mid-session executor switch — feasibility

Each CLI keeps its own native session state in an incompatible format:

| Executor | Session store | Resume semantics |
|----------|---------------|-------------------|
| `claude` | `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl` | `--resume <uuid>` continues a prior session |
| `agy`    | `~/.gemini/antigravity-cli/brain/<uuid>/` | `--continue` (single-conversation only); no per-uuid resume in 1.0.0 |
| `codex`  | TBD (pending VIB-195) | TBD |
| `opencode` | TBD (pending VIB-196) | TBD |

HoliChat's own session JSONL (`experiments/agent-shell/.sessions/*.jsonl`)
is **executor-agnostic post-VIB-194** — every event is normalized into
`TextMessage` / `ToolCall` AG-UI blocks regardless of which CLI produced
it. Downstream rendering does not need to change for a mid-session
switch.

The friction is upstream — at spawn time:

* **Option (a) — No context carryover.** Mid-session, swap the
  `spawnX()` dispatch target. The new executor starts fresh from its
  own POV; HoliChat shows a visible boundary marker
  (`Custom { name: 'executor_switched', from: 'claude', to: 'agy' }`)
  in the transcript. UX cost: user re-states context. Implementation
  cost: low — `executor` becomes a per-turn field, dispatch switches.
* **Option (b) — Replay HoliChat history through the new executor.**
  Synthesise a "previous conversation" preamble from the HoliChat
  JSONL and feed it as the new executor's first prompt. UX cost: lost
  fidelity (no native thinking/tool-call replay; only assistant text
  + user turns). Implementation cost: medium-high — need a per-
  executor "history → prompt prefix" assembler, and the prefix risks
  hitting prompt-length limits on long transcripts.

**Recommendation for v1**: **Option (a) is deferred**, not shipped.
Even (a) is cheap to wire but adds a state-management surface
(per-turn vs per-session executor, what to do on reload-restore,
boundary marker semantics) that the v1 ergonomic goal — "stop
restarting the server when I want to try agy" — does not require.
Session-start-only picker already eliminates the daily friction;
mid-session switch is an iteration we can land cleanly once the
codex/opencode siblings merge and we have ≥3 executors actually
worth switching between.

A follow-up issue captures the deferred work (`VIB-198 — mid-session
executor switch`, scope: option (a) with the boundary marker).

### 2. Per-session storage

Chosen: **persist executor as a field on the session JSONL's
`session_started` line + carry on the in-memory `Session` record**.
This is the same pattern as `cwd` — read at session creation, never
mutated thereafter (until VIB-198 if we ship the mid-session switch).

* `POST /api/sessions { cwd, executor? }` — body extension. Missing
  `executor` falls back to `env.executor` (the env-default path
  preserved for backwards compat with the existing dev workflow).
* `Session.executor: 'claude' | 'agy' | …` — new required field on
  the in-memory record.
* Reload-restore (VIB-118 / VIB-129) reads the JSONL's
  `session_started.executor` on resume so the spawn dispatch picks
  the right `spawnX()` automatically.

### 3. Discovery / registry

`GET /api/executors` returns:

```ts
type ExecutorInfo = {
  name: 'claude' | 'agy' | 'codex' | 'opencode';
  label: string;                 // 'Claude', 'Antigravity (agy)', …
  installed: boolean;            // `which <name>` resolved
  version: string | undefined;   // best-effort `--version` probe
  supported: boolean;            // dispatchable today (claude+agy ✓; codex+opencode pending siblings)
  models: ModelInfo[];           // per-executor model discovery via executor-models.ts
};
```

Implementation seams:

* Binary detection — `Bun.which('<name>')` is a single seam in
  `executor-registry.ts`. Cheap (single `stat` per executor); we
  cache the result for the process lifetime.
* Version probe — best-effort `<name> --version` with a 1s timeout;
  any failure → `undefined` so the registry call cannot hang on a
  broken binary.
* Model discovery — extend the existing `executor-models.ts` pattern.
  `listAgyModels()` already exists; we add `listClaudeModels()`
  (returns the canonical 3-model allow-list as `source: 'fallback'`
  since the claude CLI has no `--list-models`) and stub
  `listCodexModels()` / `listOpenCodeModels()` returning empty arrays
  until the sibling adapters land.
* `supported` flag — hardcoded today (`claude` + `agy` = true,
  `codex` + `opencode` = false). Once VIB-195 / VIB-196 merge they
  flip their own flags. Future-proofs the UI: a sibling can land
  and the picker auto-extends without a synchronous merge ordering.

### 4. UI model — anti-pattern elimination

`packages/local-web` / `experiments/agent-shell/web/App.tsx` currently
hardcodes `MODEL_OPTIONS` (the constant flagged in
`memory: feedback_dynamic_model_discovery.md`). This spike confirms
the eliminative shape:

* On app load, fetch `GET /api/executors` once.
* `MODEL_OPTIONS` becomes a function of the current session's
  executor: `currentExecutor.models`.
* Effort selector stays Claude-specific (only `spawnClaude` reads
  `--effort`). For non-Claude executors the effort dropdown hides.
* New session dialog shows: executor radio buttons → model dropdown
  populated from the chosen executor's `models[]`.
* Header chrome gains an "executor badge" (icon + label) for the
  current session.

## Track 2 — Implementation plan (shipped)

### Server
1. `experiments/agent-shell/server/executor-registry.ts` — new module
   exposing `listExecutors(): Promise<ExecutorInfo[]>` with binary
   detection, version probe, and per-executor model dispatch.
2. `executor-models.ts` — add `listClaudeModels()`,
   `listCodexModels()`, `listOpenCodeModels()` stubs.
3. `routes.ts` —
   * `GET /api/executors` route delegating to `listExecutors()`.
   * `POST /api/sessions { cwd, executor? }` body extension; persist
     `executor` on `session_started` JSONL line.
   * `runTurn` reads `s.executor` for spawn dispatch (no longer
     `env.executor`).
4. `sessions.ts` — `Session.executor` field + `acquire()` accepts it.
5. `spawn.ts` — `spawnClaude` (the dispatch entry) accepts an
   optional `executor` opt that wins over `env.executor`. Existing
   `env.executor` continues to act as the fallback default.

### UI
6. `App.tsx` —
   * Remove the hardcoded `MODEL_OPTIONS` constant.
   * Add `useExecutors()` hook hitting `/api/executors`.
   * Model dropdown becomes contextual to the active session's
     executor.
   * New-session dialog (or inline header control) chooses executor.
   * Executor badge in header.

### Not shipped (deferred)
* Mid-session switch (VIB-198 — scoped to option (a)).
* `PATCH /api/sessions/:id { executor }` — deferred with the switch.
* Per-executor MCP server config UI.
* Cost telemetry hooks (HOL-661 future).

## Smoke test (live, no fixtures — VIB-193 lesson)

1. `bun run dev` (no `AGENT_SHELL_EXECUTOR`).
2. Open shell — picker shows `Claude` (default), `agy` selectable,
   `codex` / `opencode` dimmed (binaries detected but not
   dispatchable yet — VIB-195/196 pending).
3. Start a session as `claude`; send "hello"; verify Claude streaming
   path renders.
4. Start a **new** session as `agy`; send "hello"; verify agy
   transcript-tail path renders.
5. Reload page; verify each session picks up its persisted executor
   (no cross-contamination).

## CRITICAL wisdom applied

| # | Wisdom | Applied where |
|---|--------|---------------|
| 1 | Dynamic model discovery, no hardcoded list | `MODEL_OPTIONS` removed; `executor-models.ts` extended per-executor |
| 2 | HOL-659 vendor-agnostic UX | Picker is the ONLY UI surface that reveals which CLI is active; all downstream rendering stays executor-agnostic |
| 3 | VIB-194 normalization | Confirmed downstream renderers don't change; only spawn dispatch shifts |
| 4 | HOL-660 approval engine | Approval surface stays per-event; picker does not box future executors out |
| 5 | HOL-661 cost mgmt | Registry shape leaves a hook for per-executor cost metadata (not populated v1) |
| 6 | Don't break default flow | `env.executor` retained as fallback default; fresh install with no choice = Claude |
| 7 | Live smoke required | See "Smoke test" above; ran against real `claude` + `agy` binaries |
