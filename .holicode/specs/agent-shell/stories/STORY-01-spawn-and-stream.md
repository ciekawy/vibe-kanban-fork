# STORY-01 — Developer spawns Claude in a chosen workspace

| Field | Value |
|---|---|
| Issue | (created in Phase 5; sub-issue of VIB-98) |
| Parent Epic | VIB-98 |
| Status | active |
| Priority | high |

## User Story

As a fork maintainer iterating on a coding session, I want to point the
agent-shell at a working directory and connect a browser tab, so that the
shell is ready to forward my next message into a fresh `claude` subprocess
and stream events back to me.

## Acceptance Criteria (Given / When / Then)

### Scenario 1: Create a session in a valid CWD
**GIVEN** the agent-shell backend is running on `http://localhost:5180` and
no session is currently active
**WHEN** the user issues `POST /api/sessions` with body
`{ "cwd": "<absolute path to an existing readable directory>" }`
**THEN** the response status is 201, the body contains
`{ "session_id": "<uuid>", "cwd": "<absolute>", "status": "ready" }`,
and a JSONL log file at
`<repo>/experiments/agent-shell/.sessions/<session_id>.jsonl` is created
containing a `session_started` line.

### Scenario 2: Reject a session in a non-existent CWD
**GIVEN** the backend is running and no session is active
**WHEN** the user issues `POST /api/sessions` with `{ "cwd": "/no/such/dir" }`
**THEN** the response status is 400 with
`{ "error": "cwd_not_found", "cwd": "/no/such/dir" }` and no session record
or log file is created.

### Scenario 3: Refuse a second concurrent session (single-session v0.1)
**GIVEN** session `A` is currently active
**WHEN** the user issues a second `POST /api/sessions`
**THEN** the response status is 409 with
`{ "error": "session_active", "session_id": "<A>" }` and session `A` is
unchanged.

### Scenario 4: Connect SSE stream and receive RunStarted-like init
**GIVEN** session `A` exists
**WHEN** the frontend opens an `EventSource` against
`GET /api/sessions/:id/events`
**THEN** within 500ms the channel emits one AG-UI-style `RunStarted` event
with `threadId == session.id` and `runId == "session-init"`, after which the
channel remains open and idle until the first user message is sent.

### Scenario 5: Reconnect SSE replays the last turn's RunStarted + terminal event
**GIVEN** the SSE stream was open and is then closed by the client
**WHEN** the client re-opens `GET /api/sessions/:id/events`
**THEN** the new connection replays the most recent `RunStarted` AND, if
the corresponding turn already completed, its matching `RunFinished` /
`RunError` so the client's reducer reaches the same `isRunning = false`
state without observing an incomplete in-flight run; prior turn deltas
are **not** re-emitted (full delta replay deferred to v0.2).

**Historical (VIB-107 finding G; resolved by VIB-108)**: pre-fix, the
backend replayed only the last `RunStarted` with no terminal event, and
the reducer's session-init carve-out (which only matches
`runId === "session-init"`) left `isRunning = true` until the next turn
started. The chosen fix was **(a) backend replays the matching terminal
event** — keeps the AG-UI contract clean for any client and avoids
pushing timing/inference logic into the reducer. Option (b) — broader
client-side stale-`RunStarted` detection — was rejected on those
grounds.

### Scenario 6: Idle timeout cleans up
**GIVEN** session `A` exists and the SSE stream has been disconnected for
≥ 15 minutes with no further `POST /messages`
**WHEN** the cleanup tick runs
**THEN** session `A` is removed from the in-memory map (the JSONL log is
preserved), and a fresh `POST /api/sessions` succeeds.

## Components

- `experiments/agent-shell/server/sessions.ts` — session map + lifecycle
- `experiments/agent-shell/server/routes.ts` — Hono routes for
  `/api/sessions`, `/api/sessions/:id/events`
- `experiments/agent-shell/server/log.ts` — JSONL append log

## Tasks

- T1 — Workspace setup (Bun + Hono + Vite skeleton)
- T2 — Backend: process spawner + stream-json parser (delivers most of this
  story's backend-only scope; spawn happens lazily on first user message,
  but session-record creation is here)

## Notes / Test Hooks

- Tests can use a `mock` mode env var (`AGENT_SHELL_MOCK_FIXTURE=<path>`)
  that stubs the actual `Bun.spawn` and replays a fixture JSONL instead.
  The backend is otherwise unchanged. Defined in TD §6.
