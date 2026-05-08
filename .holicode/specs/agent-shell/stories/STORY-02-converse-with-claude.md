# STORY-02 — Developer converses with Claude through the shell

| Field | Value |
|---|---|
| Issue | (created in Phase 5; sub-issue of VIB-98) |
| Parent Epic | VIB-98 |
| Status | active |
| Priority | high |

## User Story

As a fork maintainer running a coding session, I want to send messages to
`claude` through the shell and watch the assistant respond live with text,
thinking, and tool-use, so that I can use the shell as a working substitute
for VK on simple tasks.

## Acceptance Criteria (Given / When / Then)

### Scenario 1: Send first user message; assistant text streams in
**GIVEN** session `A` is connected via SSE and has not yet exchanged any
messages
**WHEN** the user types "what files are in this directory?" in the composer
and clicks Send
**THEN** the SSE stream receives, in order, AG-UI events:
1. `TextMessageStart { messageId: <user-msg-id>, role: "user" }`
2. `TextMessageContent { messageId: <user-msg-id>, delta: "what files are in this directory?" }`
3. `TextMessageEnd { messageId: <user-msg-id> }`
4. (after `claude` starts responding) one or more
   `TextMessageStart`/`TextMessageContent`/`TextMessageEnd` triples with
   `role: "assistant"` whose deltas reproduce the assistant turn text.
5. `RunFinished { runId: <turn-id>, outcome: { type: "success" } }`

The frontend renders the user bubble immediately on send, then renders an
assistant bubble that grows as deltas arrive, and finally settles when
`RunFinished` is observed.

### Scenario 2: Tool-use block surfaces a placeholder card
**GIVEN** the assistant turn issues a `tool_use` (e.g., `Bash` with
`command: "ls"`)
**WHEN** the backend parses the corresponding stream-json line
**THEN** the SSE stream emits, in order:
1. `ToolCallStart { toolCallId, toolCallName: "Bash", parentMessageId }`
2. `ToolCallArgs { toolCallId, delta: "<json fragment>" }` — one or more
3. `ToolCallEnd { toolCallId }`
4. `ToolCallResult { toolCallId, content: "<truncated tool output>",
   role: "tool" }` — when the next stream-json line provides it

The frontend renders a `Tool: Bash` placeholder card with truncated args and
a result body once `ToolCallResult` arrives. No diff viewer; no approval.

### Scenario 3: Thinking block collapses into a "Thinking" affordance
**GIVEN** the assistant turn includes a thinking block
**WHEN** stream-json emits the corresponding `thinking` content delta
**THEN** the SSE stream emits a `Custom { name: "thinking", value: {
messageId, delta } }` event sequence (start, content, end mirror the
TextMessage lifecycle but on the `Custom` channel).
**AND** the frontend collapses the thinking content into a single
`<details><summary>Thinking</summary>…</details>`-style block embedded in
the assistant message.

### Scenario 4: Cancel stops the turn cleanly
**GIVEN** an assistant turn is in progress
**WHEN** the user clicks the Stop button (which issues
`POST /api/sessions/:id/cancel`)
**THEN** the backend kills the `claude` subprocess (SIGTERM, then SIGKILL
after 2s); the SSE channel emits
`Custom { name: "run_cancelled", value: { runId } }` followed by
`RunFinished { runId, outcome: { type: "cancelled" } }`; the frontend marks
the in-flight assistant message as incomplete and re-enables the composer.

### Scenario 5: claude exits non-zero — RunError + session marked failed
**GIVEN** an assistant turn is in progress
**WHEN** `claude` exits with a non-zero code (or its stderr contains
`Error: invalid API key`)
**THEN** the SSE channel emits `RunError { message: <stderr tail>,
code: <exit code> }`, marks the session `failed`, and subsequent
`POST /messages` returns 409 until the session is reset (deferred — for
v0.1 the user simply creates a new session).

### Scenario 6: Reject `POST /messages` when session not ready
**GIVEN** no session exists OR the session is `failed`
**WHEN** the user issues `POST /api/sessions/:id/messages`
**THEN** the response is 404 (no session) or 409 (failed) with no AG-UI
event emitted.

### Scenario 7: JSONL log mirrors every line and event
**GIVEN** any of the above scenarios runs
**WHEN** the scenario completes
**THEN** `<repo>/experiments/agent-shell/.sessions/<id>.jsonl` contains:
- one `cli_line` entry per parsed `claude` stream-json line
- one `agui_event` entry per emitted AG-UI event
- in interleaved chronological order (each entry has a millisecond
  `t` field)

## Components

- `experiments/agent-shell/server/spawn.ts` — Bun.spawn wrapper
- `experiments/agent-shell/server/parser.ts` — stream-json line parser
- `experiments/agent-shell/server/agui.ts` — stream-json → AG-UI event
  emitter
- `experiments/agent-shell/server/sse.ts` — Hono streamSSE wiring
- `experiments/agent-shell/web/runtime/useAgentShellRuntime.ts` —
  SSE → ThreadMessageLike[] reducer hook
- `experiments/agent-shell/web/components/MessageList.tsx` — assistant-ui
  Thread render + custom `data-vk-thinking` and `data-vk-tool` parts

## Tasks

- T2 — Backend: process spawner + stream-json parser
- T3 — Backend: AG-UI emitter over SSE
- T4 — Frontend: assistant-ui ExternalStoreRuntime hook
- T5 — Frontend: message rendering (markdown + thinking + tool placeholder)
- T6 — Frontend: composer wiring (send + cancel)

## Notes / Test Hooks

- The fixture file checked in for T7 contains representative stream-json for
  one user turn that exercises text, thinking, and tool-use; T2 is verified
  to produce identical AG-UI emissions when fed this fixture (offline,
  without a real `claude` binary).
