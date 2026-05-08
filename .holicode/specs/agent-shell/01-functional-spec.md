# agent-shell POC — Functional Specification

| Field | Value |
|---|---|
| Epic | VIB-98 |
| Phase | 2 — Functional |
| Depends on | `00-business-context.md` |
| Stories | `stories/STORY-01-spawn-and-stream.md`, `stories/STORY-02-converse-with-claude.md`, `stories/STORY-03-developer-can-iterate.md` |

## System Boundary (functional view)

```
                    ┌─────────────────────────┐
   browser tab ──── │   agent-shell frontend  │
                    │  (React + Vite +        │
                    │   @assistant-ui/react)  │
                    └──────────┬──────────────┘
                               │  HTTP (POST + SSE)
                               ▼
                    ┌─────────────────────────┐
                    │   agent-shell backend   │
                    │   (Bun + Hono)          │
                    └──────────┬──────────────┘
                               │  Bun.spawn() stdin/stdout
                               ▼
                    ┌─────────────────────────┐
                    │   claude (stream-json)  │
                    └─────────────────────────┘
                               │
                               ▼
                       Anthropic API
```

The system as a whole is operated by **one** human developer on `localhost`,
in **one** browser tab, with **one** active CLI session, against **one**
locally-installed `claude` binary.

## Capabilities (v0.1)

C1. **Start a session in a chosen working directory.** The user opens the web
UI; the backend creates an in-memory session record bound to the supplied
absolute working directory, allocates a `session_id` (UUID v7 if available,
else v4), and prepares to spawn `claude`.

C2. **Send a user message and stream the assistant response.** The user types
a message in the composer and sends it. The backend writes the message into
`claude`'s stdin (using `--input-format=stream-json` or — see TD — first-turn
prompt arg). It parses each `claude` stream-json line and emits AG-UI events
over an SSE channel held open by the frontend.

C3. **Render an assistant turn live in the chat UI.** The frontend receives
AG-UI events, projects them into `ThreadMessageLike[]`, and displays them via
`@assistant-ui/react`. A user message appears immediately on send; an
assistant message materializes incrementally as `TextMessageContent` deltas
arrive; thinking blocks (when present) collapse into a "Thinking" affordance.

C4. **Show tool-use placeholders during a turn.** When `claude` emits a
`tool_use` content block, the shell renders a minimal "Tool: <name>"
placeholder card with truncated JSON args. No diff viewer, no approval flow
— v0.1 is `--dangerously-skip-permissions`. Tool results render as a small
result card.

C5. **Cancel an in-flight turn.** A "Stop" button sends a cancel request; the
backend kills the `claude` subprocess; the frontend marks the in-flight
assistant message as incomplete.

C6. **Persist a session log.** Every parsed `claude` line plus every emitted
AG-UI event is appended to a JSONL file under
`experiments/agent-shell/.sessions/<session_id>.jsonl` so the conversation
can be inspected after the run.

C7. **Run side-by-side with VK.** The same `claude` binary, model selection,
and CWD can be used in VK and agent-shell within minutes of each other; T8
documents the comparison procedure.

## Non-Capabilities (v0.1)

- No edit-and-rerun, no branching, no fork.
- No attachments / file uploads.
- No model selector (single fixed default; configured via env var).
- No approvals, no HITL.
- No multiple sessions in one server, no session list in UI.
- No persistence across restarts beyond the JSONL log.
- No auth.

## Domain Vocabulary (used in stories and TD)

| Term | Meaning |
|---|---|
| Session | One running `claude` subprocess plus its in-memory message list and JSONL log |
| Turn | One user message + the assistant's complete response (text, thinking, tool-use, tool-result, finish) |
| stream-json line | A single JSON object emitted by `claude --output-format=stream-json` on its stdout, terminated by `\n` |
| AG-UI event | A typed JSON object conforming to the AG-UI event taxonomy (`type` field), serialized as the SSE `data:` payload |
| ThreadMessage | An assistant-ui `ThreadMessageLike` record; the unit of UI state |
| Composer | The user-input area; in v0.1 a plain `<textarea>` + send button (no markdown editor) |

## User Stories (EARS-style)

The full story texts live in `stories/`. Each is referenced by an
EARS-format pattern: `WHILE/WHEN <trigger>, <system> SHALL <response>`.

### STORY-01 — Developer spawns Claude in a chosen workspace
- **WHEN** the developer issues `POST /api/sessions` with a `cwd` value, the
  backend **SHALL** create a session record and prepare to spawn `claude` in
  that CWD.
- **WHEN** the developer connects to `GET /api/sessions/:id/events` (SSE),
  the backend **SHALL** stream a `RunStarted`-like initialization event and
  remain open for subsequent events.

### STORY-02 — Developer converses with Claude through the shell
- **WHEN** the developer sends a message via `POST /api/sessions/:id/messages`,
  the system **SHALL** echo the message into the SSE channel as a
  `TextMessageStart`/`TextMessageContent`/`TextMessageEnd` triple with
  `role: "user"`, then forward the prompt to `claude`.
- **WHILE** `claude` is producing the assistant turn, the system **SHALL**
  emit AG-UI events for assistant text deltas, thinking blocks (as `Custom`
  events), and tool-use blocks (`ToolCallStart`/`ToolCallArgs`/`ToolCallEnd`/
  `ToolCallResult`).
- **WHEN** the assistant turn finishes (i.e., `claude` emits a
  `type: "result"` line), the system **SHALL** emit `RunFinished` and stop
  buffering.
- **WHEN** the developer clicks "Stop" mid-turn, the backend **SHALL** kill
  the `claude` process and emit a `RunFinished` event with
  `outcome.type: "cancelled"` (using the AG-UI `Custom` extension if a typed
  cancel outcome is unavailable; see TD).

### STORY-03 — Developer iterates on the shell itself
- **WHEN** the developer runs `pnpm run dev` (or `bun run dev`) at the
  agent-shell root, both backend and frontend **SHALL** start; saving a
  source file **SHALL** reload the affected side within ≤ 2s.
- **WHEN** the developer runs the Playwright E2E test, the system **SHALL**
  start a backend stubbed with a fixture stream-json file, drive a synthetic
  user message through the UI, and assert that the rendered DOM contains the
  expected user/assistant text within ≤ 5s.
- **WHEN** the developer follows the side-by-side runbook, the developer
  **SHALL** be able to launch agent-shell and VK against the same model in
  ≤ 5 minutes and observe the same conversation rendered through both.

Each story has a dedicated file under `stories/` with detailed Given/When/Then
scenarios.

## Cross-Cutting Quality Requirements

- **Latency**: shell pipeline must add ≤ 100ms to first-token latency.
- **Memory**: in-memory session map MUST drop a session on disconnect+timeout
  (15 min idle); JSONL log persists.
- **Crash isolation**: if `claude` exits non-zero, the SSE channel emits
  `RunError` with the exit code and stderr tail, then closes; the session
  becomes `failed` and `POST /messages` returns 409 until cleared.
- **Observability**: every emitted AG-UI event is mirrored into the JSONL log
  with a millisecond timestamp.

## Open Questions for Technical Design

- TD-Q1: stream-json input mode (`--input-format=stream-json`) vs. one-shot
  prompt arg per turn — which provides cleaner multi-turn semantics with the
  Claude Code CLI? (TD recommends stream-json input for multi-turn; first
  turn may be either.)
- TD-Q2: How are partial-message tokens (`--include-partial-messages`) mapped
  into AG-UI `TextMessageContent.delta`? (TD: 1:1 — every partial message
  delta becomes one AG-UI delta, dedup by `messageId`.)
- TD-Q3: Where to put `claude` thinking blocks given AG-UI's `Reasoning*`
  family is deferred? (TD: `Custom { name: "thinking", value: { messageId,
  delta } }` in v0.1; promote to `ReasoningMessage*` in v0.2.)
