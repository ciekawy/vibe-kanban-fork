# T2 — Backend: process spawner + stream-json parser

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §3, §4, §5, §7 |
| Story | STORY-01 (Scenarios 1-3, 6), STORY-02 (parser-side acceptance) |
| Type | functional |
| Size | S (2-3 days) |
| Status | active |
| Components | `experiments/agent-shell/server/{spawn.ts,parser.ts,sessions.ts,log.ts,routes.ts}` |

## Description

Build the backend pieces that own the `claude` subprocess lifecycle, the
stream-json line parser, the in-memory session record, and the JSONL log.
This task does NOT yet emit AG-UI events over SSE — that is T3 — but it
DOES parse stream-json into a typed intermediate representation and write
the JSONL log.

Includes the `POST /api/sessions` and `POST /api/sessions/:id/messages`
HTTP endpoints. SSE wiring (`GET .../events`) is T3.

## Files to Create

```
experiments/agent-shell/server/
├── spawn.ts          (Bun.spawn wrapper, cancel, exit-code handling)
├── parser.ts         (line buffer + typed stream-json types)
├── sessions.ts       (single-session map + state machine)
├── log.ts            (JSONL append-only writer)
└── routes.ts         (Hono routes for /api/sessions[, /:id/messages])

experiments/agent-shell/test/
└── fixtures/
    └── turn-with-tool.jsonl   (empty placeholder; populated in T7 — but T2
                                may add a tiny `simple-greeting.jsonl` for
                                its own unit/integration test)
```

## Files to Modify

- `experiments/agent-shell/server/main.ts` — wire `routes.ts` into the Hono
  app; replace the placeholder `GET /api/health` with the full route module
  (health check stays).
- `experiments/agent-shell/server/env.ts` — extend with
  `AGENT_SHELL_SESSION_DIR` (default `<repo>/experiments/agent-shell/.sessions`).

## Implementation Steps

1. Define the stream-json TypeScript types in `parser.ts` based on TD §4.
   Type only the fields actually used; everything else is `unknown` /
   ignored. Source of truth: live empirical output captured during the
   spec phase (TD §4 describes the observed shape).
2. Implement `parser.ts`'s `LineBuffer` class: accumulates `Uint8Array`
   chunks, decodes UTF-8, splits on `\n`, parses each complete line as
   JSON, returns `{ valid: ParsedLine, raw: string } | { invalid:
   "syntax", raw: string }`. Reject lines > 16MB.
3. Implement `spawn.ts`'s `spawnClaude(opts)` function per TD §5.1, plus
   `cancel(proc)` (SIGTERM, then SIGKILL after 2s).
4. Implement `sessions.ts`:
   - `Session` record: `{ id, cwd, status: "ready"|"running"|"failed",
     activeProc?: Subprocess, currentRunId?, lastActivityAt }`.
   - `acquire(cwd)` returns `Session | { conflict: existingId }`.
   - `release(id)` removes the session (after killing any active proc).
   - `idleSweep()` ticked every 30s; releases sessions older than 15 min.
5. Implement `log.ts`'s `openLog(sessionId)` returning
   `{ append(entry), close() }`. Path:
   `<sessionDir>/<sessionId>.jsonl`. Each entry is
   `{ t: Date.now(), kind, ...payload }`. Buffered writes flushed on every
   call (perf is acceptable at v0.1 single-session scale).
6. Implement `routes.ts`:
   - `POST /api/sessions` → validate `cwd` exists + is dir; call
     `acquire`; create log; return `{ session_id, cwd, status }`.
   - `POST /api/sessions/:id/messages` → validate session exists +
     status is `ready`; mark `running`; call `spawnClaude` (one new
     subprocess per turn for v0.1 per TD-FOLLOWUP-1); pipe its stdout
     through `LineBuffer` and `parser`; for each parsed line, write
     `{ kind: "cli_line", line }` to the log; on `result` line set
     status back to `ready`; on non-zero exit set status `failed`.
     Return 202 immediately with the `runId` (the SSE channel from T3
     will deliver events; in T2 we just write to log).
   - `POST /api/sessions/:id/cancel` → call `cancel(activeProc)`; log
     `{ kind: "session_cancelled" }`.
   - `GET /api/sessions/:id` → return session record (debug aid).
7. Single-session enforcement: `acquire` returns `{ conflict }` if a
   session already exists; the route translates that to HTTP 409.
8. Add a tiny in-process integration test (Bun test or a script in
   `scripts/parser-smoke.ts`) that feeds `test/fixtures/simple-greeting.jsonl`
   line-by-line through the parser and asserts the typed output shape.

## Acceptance Criteria

- [ ] `bun run check` passes.
- [ ] `bun run lint` passes.
- [ ] Unit/integration smoke: feeding a small fixture JSONL line-by-line
      through `LineBuffer + parser` produces the expected typed objects
      and ignores unknown fields without throwing.
- [ ] `POST /api/sessions { cwd: "/tmp" }` returns 201 with a valid
      session_id; a `.sessions/<id>.jsonl` file is created with a
      `session_started` entry.
- [ ] `POST /api/sessions { cwd: "/no/such/dir" }` returns 400.
- [ ] A second `POST /api/sessions` while one is active returns 409.
- [ ] `POST /api/sessions/:id/messages { text: "say hi" }` returns 202
      and (manually) results in `claude` being spawned; the JSONL log
      grows with `cli_line` entries; on `result` the session status
      returns to `ready`.
- [ ] `POST /api/sessions/:id/cancel` during a running turn kills the
      subprocess (verified via `ps` / log entry) within 3s.
- [ ] If `claude` exits non-zero, the session ends in status `failed` and
      a `session_failed` entry is in the log.
- [ ] Idle sweep (manually triggered via test hook) removes a session
      after 15 min idle.

## Validation Commands

```bash
cd experiments/agent-shell
bun run check
bun run lint
bun test                         # if smoke is implemented as bun:test
# OR: bun scripts/parser-smoke.ts

# Manual integration smoke (requires `claude` binary):
bun run dev:backend &
sleep 2
curl -fsS -X POST http://localhost:5181/api/sessions \
  -H 'content-type: application/json' \
  -d "{\"cwd\":\"$PWD\"}" | jq .
# Note the session_id, then:
curl -fsS -X POST "http://localhost:5181/api/sessions/<id>/messages" \
  -H 'content-type: application/json' \
  -d '{"text":"say hi"}'
sleep 8
ls .sessions/                    # JSONL file present
head -20 .sessions/<id>.jsonl    # sees system+assistant+result entries
```

## Notes

- For the v0.1 spawn-per-turn model, `--session-id <uuid>` is passed so
  successive turns share a logical Claude Code conversation (claude's own
  session-persistence dir holds the convo). `--no-session-persistence` is
  **NOT** added because we DO want claude to remember turns; we just
  don't rely on its dir for our own log.
- If `claude` binary isn't available on the dev machine, set
  `AGENT_SHELL_MOCK_FIXTURE=...` to bypass the spawn and replay a fixture
  file instead. T2 implements this fallback for the integration test
  only; T7 expands fixture coverage.
- Cancel: `proc.kill("SIGTERM")` followed by `setTimeout(()=>proc.kill("SIGKILL"), 2000)`; record the outcome.

## Out of Scope (T3+)

- SSE channel and AG-UI event emission.
- Frontend wiring.
- `--include-partial-messages` parsing nuances (T2 supports both modes;
  T3 routes them through the AG-UI emitter).
