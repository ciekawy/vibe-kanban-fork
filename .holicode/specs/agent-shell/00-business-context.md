# agent-shell POC — Business Context

| Field | Value |
|---|---|
| Epic | VIB-98 (`Agent Shell POC: minimal TS-based VK alternative — Tier 2 build`) |
| Phase | 1 — Business |
| Status | locked (per VIB-98 description) |
| Source | this file is a summary; canonical scope lives in VIB-98 |

## Problem

Vibe Kanban (VK) couples two distinct concerns into a 30k+-LOC Rust+TS codebase:
1. **Spawn an AI coding CLI** (Claude Code, Codex, OpenCode, …) and capture its
   structured output.
2. **Render the resulting conversation** in a chat UI with tool-call cards, diffs,
   approvals, and chain-of-thought.

Area F research (`docs/research/area-f-rust-justification.md`, summarized in
`docs/research/chat-shell-deep-research-report.md`) concluded that the Rust
choice is **barely** justified for these two concerns — the CLI process is the
real performance bottleneck, not the host. VK's 5-stage derivation pipeline
(JSON Patch → Immer → derive turns → derive entries → derive timeline →
aggregator), TanStack Virtual measure jitter, and 1130-line composer container
are the source of VIB-33-class fragility.

We need **empirical evidence** — not more research — that a TS-only, KISS-grade
shell can deliver VK's two core values in 500–2000 LOC, with comparable UX, on
the same Claude Code session. If yes, the strategic options widen
(maintenance-mode VK + agent-shell sidekick; eventual replacement; or simply a
benchmark that informs future VK simplification).

## Stakeholders

| Stakeholder | Role |
|---|---|
| Single-user fork maintainer (the user) | Sole consumer of v0.1; product owner; reviewer |
| HoliCode framework | Drives planning, tracking, dispatch — not a stakeholder per se but the operating envelope |
| Future agent-shell users (deferred) | v0.2+ concern; not represented in v0.1 decisions |

No other humans are in the loop for v0.1 decisions. PoC-grade quality is
acceptable; production hardening is explicitly deferred.

## Goals

1. **Side-by-side comparable** with VK on the same Claude Code session.
   Both shells consume the *same* `claude --output-format=stream-json` byte
   stream; the operator runs them in two browser tabs and sees the same
   conversation rendered through two pipelines.
2. **500–2000 LOC** total v0.1 implementation budget (excluding generated
   `package.json` lockfiles, fixtures, vendored types). If the plan implies
   more, simplification is required before implementation starts.
3. **Designed independently** from VK. Reference VK's source only for tricky
   stream-json edge cases (e.g., partial tool-input fragments). Pipeline
   shape is fresh.
4. **Modern, light stack**: Bun + Hono + React + Vite + `@assistant-ui/react`.
   AG-UI events over SSE as the wire protocol between backend and frontend.
5. **Dev-loop time**: ≤ 2s from edit-save to browser update on either side.

## Non-Goals (v0.1)

- Multi-CLI support (Codex, Gemini, OpenCode) — single CLI in v0.1.
- Multi-session — single concurrent session per server process.
- HITL approvals via `useInterrupt` — `--dangerously-skip-permissions` only.
- Worktree management — spawn CLI in the request-supplied CWD.
- SQLite or any DB — in-memory `Map<sessionId, Session>` plus JSONL append-only
  log per session under a session-store directory.
- Authentication — localhost-only.
- Touching VK itself.

## Constraints

| Constraint | Source |
|---|---|
| Backend = Bun + Hono | VIB-98 description (locked) |
| Frontend = React + Vite + `@assistant-ui/react` | VIB-98 description (locked) |
| Wire protocol = AG-UI events over SSE | VIB-98 description (locked); chat-rendering-layer-spike Phase 5 |
| CLI invocation = `Bun.spawn()` with `--output-format=stream-json` | VIB-98 description (locked) |
| State = in-memory + JSONL session log | VIB-98 description (locked) |
| Auth = localhost-only | VIB-98 description (locked) |
| `--dangerously-skip-permissions` mode | VIB-98 description (locked); HITL deferred to v0.2 |
| Single concurrent session in v0.1 | VIB-98 description (locked) |
| Code path = `experiments/agent-shell/` | VIB-98 description; scaffold at `20903ef78` |
| Each implementation issue → own VK workspace via `workspace-orchestrate` | VIB-98 description |
| Feature branch = `feature/agent-shell-poc` | VIB-98 description |
| Branch does NOT merge to `main` until POC reviewed and approved | VIB-98 description |

## Success Metrics (v0.1)

| Metric | Target | How measured |
|---|---|---|
| Visual + functional parity with VK on a 3-turn coding session | ≥ "useful enough to keep using" subjective rating from the user | Side-by-side comparison runbook (T8) |
| Total v0.1 LOC | 500–2000 (TypeScript, excluding `node_modules`, generated types, fixtures) | `cloc` on `experiments/agent-shell/` after T7 lands |
| Dev-loop edit-to-reload | ≤ 2s | Manual stopwatch during T1 acceptance |
| Backend cold start | ≤ 1s on dev machine | `time bun run dev:backend` on first request |
| First token latency added by shell pipeline | ≤ 100ms over raw `claude` stdout | Compare wall-clock in tail-mode runbook |
| E2E test (Playwright with mocked stream-json fixture) | Green | T7 acceptance |

## Evidence Sources

- `docs/research/chat-rendering-layer-spike.md` — concrete integration verdict
  (assistant-ui via ExternalStoreRuntime, 4-6 PW for v0.1 of the *VK
  refactor*; here we are doing a fresh greenfield, which is much smaller).
- `docs/research/area-d-session-chat.md` — three migration paths analyzed;
  Path C (assistant-ui) chosen as the chat surface model for this fresh build.
- `docs/research/chat-shell-deep-research-report.md` — broader survey of
  alternatives (CopilotKit + AG-UI, AionUi fork, etc.); informed the
  decision to use AG-UI as the wire protocol while keeping the rendering
  layer in assistant-ui (i.e., a hybrid of Path A's protocol with Path C's
  rendering).
- `experiments/agent-shell/README.md` — locked v0.1 decisions.

## Risks (carried into Technical Design)

| Risk | Mitigation v0.1 |
|---|---|
| Bun is not pre-installed on the dev host | T1 documents `curl -fsSL https://bun.sh/install \| bash` as a prereq; CI uses `oven-sh/setup-bun` |
| AG-UI SSE format details are not pinned by the spec page | T2/T3 use a concrete on-the-wire convention based on Hono `streamSSE` + AG-UI event JSON in `data:` field; documented in TD |
| `claude` stream-json schema is not formally documented | T2 ships a defensive parser: only fields actually used (`type`, `message.content[]`, `result.*`) are typed; everything else passes through as `unknown` |
| LOC budget pressure if AG-UI emitter handles full event taxonomy | v0.1 emits a *minimal* AG-UI subset (RunStarted/Finished, TextMessage*, ToolCallStart/Args/End, Custom for thinking and rate limit). Reasoning + Tool + State events deferred. Documented in TD |
| Single-user assumption hides re-entrancy bugs | T2 enforces "one active session per process" via a single mutable session slot + 409 on conflict |

## Out-of-Scope Follow-Ups (deferred to v0.2 or later)

- Multi-CLI adapters via a `Spawner` interface (Codex CLI has different
  stream format; Gemini ACP integration; OpenCode runtime).
- HITL approvals: AG-UI `RunFinished` with `outcome.type: "interrupt"` →
  assistant-ui interrupt UI → `Command(resume=...)` round trip.
- Persistent SQLite store + session resume by ID across restarts.
- Worktree spawn (using VK's worktree manager as a reference).
- Multi-session UI (sidebar list).
- Token-usage gauge fed by AG-UI `Custom` events (info already available
  in the `claude` `result` JSON; just not surfaced in the v0.1 UI).

---

*Source of truth*: VIB-98 issue description on the Vibe Kanban tracker.
*Local cache*: this file. Updated only when VIB-98 description changes.
