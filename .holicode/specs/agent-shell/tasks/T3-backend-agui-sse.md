# T3 — Backend: AG-UI emitter over SSE

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §3, §4 |
| Story | STORY-01 (Scenarios 4-5), STORY-02 (Scenarios 1-7) |
| Type | functional |
| Size | S (2 days) |
| Status | active |
| Components | `experiments/agent-shell/{shared/agui-types.ts,server/{agui.ts,sse.ts,routes.ts}}` |

## Description

Layer AG-UI event emission and the SSE channel on top of T2's parser. The
backend gains a long-lived `GET /api/sessions/:id/events` SSE route that
delivers AG-UI events to a single connected frontend. Each emitted event
also lands in the JSONL log with `kind: "agui_event"`.

## Files to Create

```
experiments/agent-shell/shared/
└── agui-types.ts             (replaces T1 placeholder; full v0.1 event subset)

experiments/agent-shell/server/
├── agui.ts                   (parsed-line → AG-UI event emitter, stateful)
└── sse.ts                    (Hono streamSSE bridge + heartbeat)
```

## Files to Modify

- `experiments/agent-shell/server/routes.ts` — add
  `GET /api/sessions/:id/events`; wire `agui` into the existing
  `POST /api/sessions/:id/messages` so each parsed line produces zero or
  more AG-UI events written to the SSE channel.
- `experiments/agent-shell/server/log.ts` — accept an optional
  `agui_event` kind (likely already a no-op; just used by callers).

## Implementation Steps

1. `shared/agui-types.ts`: define TS types for the v0.1 event subset
   (TD §3.2): `RunStarted`, `RunFinished`, `RunError`,
   `TextMessageStart`, `TextMessageContent`, `TextMessageEnd`,
   `ToolCallStart`, `ToolCallArgs`, `ToolCallEnd`, `ToolCallResult`,
   `Custom`. Each has a `type` field; payloads exactly per TD §3.2.
2. `server/agui.ts`: stateful per-turn emitter:
   - `Emitter` class instantiated per turn with `(threadId, runId, sink:
     (ev) => void)`.
   - `emit(line: ParsedLine)` switches on `line.type` and emits 0+ events
     per the mapping table in TD §4.
   - Tracks open message ids (so a `TextMessageEnd` matches an earlier
     `TextMessageStart`) and open tool-call ids.
   - Handles both modes: full-message `assistant` lines (no
     `--include-partial-messages`) and partial-delta lines (with the
     flag). Per TD §4 mapping table.
   - Routes thinking blocks as `Custom { name: "thinking", value: {
     messageId, delta } }`.
   - On `result.subtype === "success"`, emits `RunFinished {
     outcome: { type: "success" } }`. On any error subtype, emits
     `RunError { message, code: subtype }`.
3. `server/sse.ts`: a thin helper around Hono's `streamSSE`:
   - `openSseChannel(c, { onAbort })` returns a `{ send(ev), close() }`
     handle plus an internal heartbeat (`: ping\n\n` every 15s).
   - Each `send(ev)` writes:
     ```
     event: <ev.type>
     data: <json without the "type" field>\n\n
     ```
     (the `type` is duplicated in `data` for tooling; SSE `event:` line
     drives clients that switch on it.)
4. `routes.ts`: implement `GET /api/sessions/:id/events`:
   - Validate session exists; bind a single SSE channel per session
     (replace any prior channel).
   - On open, replay the most-recent `RunStarted` (if no turn is in
     flight, send a session-init `RunStarted { runId: "session-init" }`).
   - Subsequent emissions come from the per-turn `Emitter` (T3 wires
     `routes.ts → emitter → channel`).
5. `routes.ts`: in `POST .../messages`, before spawning claude, emit the
   user-message AG-UI events synchronously (`TextMessageStart` /
   `Content` / `End` with `role: "user"`). Then spawn and stream as
   before, with the `Emitter` writing into the SSE channel and the JSONL
   log in parallel.
6. Cancel: when `POST .../cancel` runs, the route emits
   `Custom { name: "run_cancelled", value: { runId } }` and
   `RunFinished { outcome: { type: "cancelled" } }` into the channel.
7. Replay-on-reconnect (v0.1 minimal): on a fresh `GET .../events`, if
   the previous channel was lost mid-turn, emit a single `RunError {
   message: "channel_lost" }` to inform the client; do **not** replay
   prior deltas. Documented in STORY-01 Scenario 5.

## Acceptance Criteria

- [ ] `bun run check` passes.
- [ ] `bun run lint` passes.
- [ ] `curl -N` against `GET /api/sessions/:id/events` (after creating a
      session) receives a `RunStarted` event within 500ms.
- [ ] Sending a `POST .../messages` while listening on the SSE stream
      yields, in order: 3 user-message events, then assistant deltas,
      then `RunFinished`. Verified manually with `curl -N | head -50`.
- [ ] `Custom { name: "thinking" }` events appear when the assistant
      turn includes a `thinking` content block. (Test by prompting for
      a long answer; modern Claude usually emits thinking. If the
      installed model doesn't, mark this with a note and verify with
      the fixture path in T7.)
- [ ] `ToolCallStart`/`Args`/`End`/`Result` appear in order when the
      assistant uses a tool (e.g., prompt with "list files in /tmp" so
      it uses `Bash`).
- [ ] Cancel mid-turn yields `Custom { name: "run_cancelled" }` then
      `RunFinished { outcome: { type: "cancelled" } }` within 3s.
- [ ] JSONL log contains both `cli_line` entries (from T2) and
      `agui_event` entries in interleaved chronological order.
- [ ] Heartbeat (`: ping`) appears every ~15s on an idle SSE stream
      (verified with `curl -N` left running).

## Validation Commands

```bash
cd experiments/agent-shell
bun run check
bun run lint
bun run dev:backend &
sleep 2
SID=$(curl -fsS -X POST http://localhost:5181/api/sessions \
  -H 'content-type: application/json' \
  -d "{\"cwd\":\"$PWD\"}" | jq -r .session_id)
# Listen on SSE in one terminal:
curl -N "http://localhost:5181/api/sessions/$SID/events" &
SSEPID=$!
# Send a message in another:
curl -fsS -X POST "http://localhost:5181/api/sessions/$SID/messages" \
  -H 'content-type: application/json' -d '{"text":"say hi"}'
sleep 10
kill $SSEPID
# Inspect the log
head -30 .sessions/*.jsonl
```

## Notes

- Reasoning events are intentionally NOT emitted in v0.1 (TD §3.2). Promote
  to AG-UI `ReasoningMessage*` in v0.2 when adding multi-CLI.
- If `--include-partial-messages` produces excessive AG-UI volume,
  v0.1 ships as-is; T6 can add client-side throttling. v0.2 may add
  server-side coalescing (TD §9 risk).

## Out of Scope (T4+)

- Frontend SSE consumer / runtime hook.
- DOM rendering of any kind.
