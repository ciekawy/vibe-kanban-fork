# agent-shell POC — Technical Design (TD-001)

| Field | Value |
|---|---|
| Epic | VIB-98 |
| Phase | 3 — Technical Design |
| Depends on | `00-business-context.md`, `01-functional-spec.md` |
| Status | active |

This TD is **architecture-first**. It does not specify file-by-file code; it
fixes the boundaries, contracts, and pipeline shape so that the per-task
specs in `tasks/` can each be implemented in 1-3 days by a single agent.

---

## 1. System Boundaries

### 1.1 Process boundaries

```
┌──────────────────────┐   ┌────────────────────────┐   ┌──────────────────────┐
│ Browser (single tab) │   │ Bun runtime (one proc) │   │ claude (subprocess)  │
│  - Vite dev server   │   │  - Hono HTTP server    │   │  - stream-json on    │
│    (port 5180)       │◄──┤  - SSE channel         │◄──┤    stdout            │
│  - assistant-ui      │   │  - JSONL log writer    │──►│  - stdin (stream-    │
│    Thread component  │   │  - Bun.spawn child     │   │    json input mode)  │
└──────────────────────┘   └────────────────────────┘   └──────────────────────┘
            ▲                          ▲
            │ HTTP REST + SSE          │
            └──────────────────────────┘
```

The Bun runtime is **one** OS process. All v0.1 state lives in this process's
memory plus the JSONL log on disk. There is **one** `claude` subprocess at any
time.

### 1.2 Code-tree boundaries

```
experiments/agent-shell/
├── README.md                      (T8 expands)
├── package.json                   (root; dev/build/test scripts)
├── tsconfig.base.json
├── server/
│   ├── main.ts                    (Bun entry; starts Hono)
│   ├── routes.ts                  (Hono route declarations)
│   ├── sessions.ts                (in-memory session map)
│   ├── spawn.ts                   (Bun.spawn wrapper + cancel)
│   ├── parser.ts                  (stream-json line parser, types)
│   ├── agui.ts                    (parser output → AG-UI events)
│   ├── sse.ts                     (Hono streamSSE bridge)
│   ├── log.ts                     (JSONL append-only log)
│   └── env.ts                     (env var typing + defaults)
├── web/
│   ├── index.html
│   ├── main.tsx                   (Vite entry; AssistantRuntimeProvider)
│   ├── App.tsx                    (layout: header, MessageList, Composer)
│   ├── runtime/
│   │   ├── useAgentShellRuntime.ts  (SSE consumer + ExternalStoreRuntime)
│   │   ├── reducer.ts             (AG-UI events → ThreadMessageLike[])
│   │   └── types.ts               (shared TS types for AG-UI events)
│   └── components/
│       ├── MessageList.tsx
│       ├── Composer.tsx
│       └── ToolCard.tsx
├── shared/
│   └── agui-types.ts              (AG-UI event TS types; imported by both
│                                   server/ and web/)
├── test/
│   ├── e2e/
│   │   └── basic-turn.spec.ts
│   └── fixtures/
│       └── turn-with-tool.jsonl
├── docs/
│   └── side-by-side.md
└── .sessions/                     (gitignored; runtime JSONL logs)
```

`server/` and `web/` share only `shared/agui-types.ts` (pure TS types, no
runtime dependency). Vite builds `web/` only; Bun runs `server/` directly
(no bundle step needed in v0.1).

---

## 2. Quality Attributes (with concrete budgets)

| Attribute | Budget | Verification |
|---|---|---|
| Total v0.1 SLOC (TS+TSX, excl. fixtures, generated, lockfiles) | 500–2000 (**comparison baseline, not a hard gate** — see §11) | `cloc experiments/agent-shell --not-match-d='node_modules\|.sessions'` after T7 |
| First-token latency added by shell | ≤ 100ms over raw `claude` stdout | Manual stopwatch in T8 runbook |
| Backend cold start | ≤ 1s | `time bun server/main.ts` until "listening" log line |
| Dev hot-reload (per side) | ≤ 2s save→browser | Manual stopwatch in T1 acceptance |
| Memory ceiling per session | ≤ 100MB (incl. JSONL buffer) | `ps -o rss` after a 50-turn run |
| Crash isolation: `claude` non-zero exit | Backend stays up; subsequent `POST /sessions` works | T2 unit test |

KISS / DRY guardrail: any helper used in only one place gets inlined; any
3-line block repeated twice gets extracted only on the third occurrence.

---

## 3. Wire Protocol — AG-UI over SSE

### 3.1 Transport

- HTTP `GET /api/sessions/:id/events` upgrades to SSE via Hono `streamSSE`.
- Each SSE message:
  ```
  event: <ag-ui event type>
  data: <json>\n\n
  ```
  where `<json>` is the AG-UI event payload (without the `type` field —
  that's already in the SSE `event:` line; both are emitted for tooling
  compatibility, see §3.4 example).
- Heartbeat: a comment line `: ping` every 15s to keep idle proxies from
  killing the connection.

### 3.2 Event subset emitted in v0.1

Subset chosen to cover STORY-02 with minimum surface area. Reasoning,
StateDelta/Snapshot, MessagesSnapshot, and the Tool-result `messageId`
threading are deferred to v0.2.

| AG-UI event | When emitted | Payload (mandatory v0.1 fields) |
|---|---|---|
| `RunStarted` | First SSE message after session bind, and at the start of each turn | `{ threadId, runId }` |
| `RunFinished` | After `claude` `result` line, OR on cancel, OR on error | `{ runId, outcome: { type: "success"\|"cancelled" } }` |
| `RunError` | `claude` non-zero exit, or unparseable line, or spawn failure | `{ message, code? }` |
| `TextMessageStart` | First text content delta of a (user or assistant) message | `{ messageId, role: "user"\|"assistant" }` |
| `TextMessageContent` | Each text delta | `{ messageId, delta }` |
| `TextMessageEnd` | Message completes (claude `stop_reason` or end of partial-message stream for that messageId) | `{ messageId }` |
| `ToolCallStart` | `tool_use` content block opens | `{ toolCallId, toolCallName, parentMessageId }` |
| `ToolCallArgs` | `tool_use.input` JSON fragment | `{ toolCallId, delta: <string> }` |
| `ToolCallEnd` | `tool_use` content block closes | `{ toolCallId }` |
| `ToolCallResult` | matching `tool_result` content block arrives in next stream-json line | `{ toolCallId, content: <string>, role: "tool" }` |
| `Custom` | `thinking` blocks (v0.1 routing); `run_cancelled`; `backend_reloaded` | `{ name, value }` |

**Rationale for `Custom { name: "thinking" }` in v0.1**: AG-UI does have a
`Reasoning*` family, but adopting it requires the frontend to render a
distinct message role + dedup logic. Single-purpose `Custom` event lets the
frontend treat thinking as a sub-part of the assistant message via a tiny
reducer rule, saving ~80 SLOC. Promote to `ReasoningMessage*` in v0.2 when
adding multi-CLI support (Codex emits formal reasoning events).

### 3.3 Host message id contract (one host id per assistant turn)

The emitter assigns ONE AG-UI `messageId` per upstream Anthropic
assistant message. That host id IS the upstream `message.id` from the
`stream_event { event: message_start }` line (or the `message.id` of the
trailing whole `assistant` line in non-partial mode). All AG-UI events
that belong to the same assistant message share that host id:

- `TextMessageStart { messageId: <host>, role: "assistant" }` — emitted
  exactly once per host, lazily on the first relevant content block of
  any kind.
- `TextMessageContent { messageId: <host>, delta }` — zero or more
  (multiple text blocks within one upstream message stream as repeated
  `TextMessageContent` under the SAME host id; see §6.3).
- `TextMessageEnd { messageId: <host> }` — exactly once per host, on
  upstream `message_stop` or the trailing whole-message line.
- `ToolCallStart { toolCallId, toolCallName, parentMessageId: <host> }` —
  zero or more; `parentMessageId` always points back at the host so the
  reducer can attach the tool to the right assistant bubble.
- `ToolCallArgs / ToolCallEnd / ToolCallResult` — keyed by `toolCallId`
  (the upstream `tool_use.id` or `tool_result.tool_use_id`); the host id
  is implicit via the parent-resolution chain.
- `Custom { name: "thinking", value: { messageId: <host>, delta } }` —
  zero or more; thinking deltas attach to the host via `messageId`.

#### Worked example: one host, interleaved text + tool + thinking

For an upstream assistant message `msg_01` with content blocks
`[text("I'll list the files."), tool_use(Bash, …), text(" Done."), thinking("…")]`,
the emitter produces (host id = `msg_01`):

```
TextMessageStart    { messageId: "msg_01", role: "assistant" }
TextMessageContent  { messageId: "msg_01", delta: "I'll list the files." }
ToolCallStart       { toolCallId: "tc_1", toolCallName: "Bash", parentMessageId: "msg_01" }
ToolCallArgs        { toolCallId: "tc_1", delta: "{\"command\":\"ls\"}" }
ToolCallEnd         { toolCallId: "tc_1" }
TextMessageContent  { messageId: "msg_01", delta: " Done." }
Custom              { name: "thinking", value: { messageId: "msg_01", delta: "…" } }
TextMessageEnd      { messageId: "msg_01" }
```

Note that there is exactly **one** `TextMessageStart` and **one**
`TextMessageEnd` for the host — multiple text blocks under one upstream
message render as a single continuous text bubble. The interleaved
ordering on the wire (`text, tool, text, thinking`) is preserved and
must not be reshuffled by downstream consumers — see §6.2.

### 3.4 Concrete SSE example (one assistant turn with one tool call)

```
event: RunStarted
data: {"threadId":"<sid>","runId":"turn-1"}

event: TextMessageStart
data: {"messageId":"u-1","role":"user"}

event: TextMessageContent
data: {"messageId":"u-1","delta":"list files"}

event: TextMessageEnd
data: {"messageId":"u-1"}

event: TextMessageStart
data: {"messageId":"a-1","role":"assistant"}

event: TextMessageContent
data: {"messageId":"a-1","delta":"I'll list the files."}

event: TextMessageEnd
data: {"messageId":"a-1"}

event: ToolCallStart
data: {"toolCallId":"tc-1","toolCallName":"Bash","parentMessageId":"a-1"}

event: ToolCallArgs
data: {"toolCallId":"tc-1","delta":"{\"command\":\"ls\"}"}

event: ToolCallEnd
data: {"toolCallId":"tc-1"}

event: ToolCallResult
data: {"toolCallId":"tc-1","content":"file1\nfile2\n","role":"tool"}

event: RunFinished
data: {"runId":"turn-1","outcome":{"type":"success"}}
```

---

## 4. Stream-json → AG-UI mapping

`claude --output-format=stream-json --verbose` emits JSON lines with these
top-level `type` values. Empirical authority: `experiments/agent-shell/server/agui.ts`
(landed via VIB-100/VIB-101). The TD's earlier shape for partial-message
streaming (a `text_delta` content block inside the `assistant` message) was
incorrect — the actual emitter consumes `stream_event` lines that mirror
the Anthropic API streaming events and dedups them against the trailing
full `assistant` line by `message.id`. Amended accordingly below.

### 4.1 Top-level line → AG-UI mapping

| stream-json line | AG-UI emission |
|---|---|
| `{type:"system",subtype:"init"\|"status"\|..., ...}` | none (ignored; logged to JSONL only). VIB-100 observed `claude 2.1.112` emits `system { subtype:"status" }` lines that aren't in the TD — they remain log-only. |
| `{type:"stream_event", event:{...}}` (with `--include-partial-messages`) | see §4.2 |
| `{type:"assistant", message:{id, content:[…], …}}` (whole-message line; always arrives at the end of a partial-message turn AND as the only assistant line when `--include-partial-messages` is off) | see §4.3 |
| `{type:"user", message:{content:[{type:"tool_result", tool_use_id, content}, ...], ...}}` (claude echoes tool_result blocks back as a synthetic user message) | one `ToolCallResult { toolCallId: tool_use_id, content: <string-coerced>, role: "tool" }` per `tool_result` block |
| `{type:"rate_limit_event", rate_limit_info:{...}}` | none in v0.1 (logged only) |
| `{type:"result", subtype:"success", ...}` | `RunFinished { runId, outcome: { type: "success" } }` |
| `{type:"result", subtype:"error_max_turns"\|"error_during_execution"\|...}` OR `{type:"result", is_error:true, ...}` | `RunError { message: <result.result string or `claude_<subtype>`>, code: <subtype> }` |
| any other / unknown `type` | log-only; no AG-UI emission |

### 4.2 Partial-message mode — `stream_event` → AG-UI

When `--include-partial-messages` is set (the PoC default), claude emits
`stream_event` lines mirroring the Anthropic Messages streaming API, then
emits a single trailing full `assistant` line per message. The emitter
holds per-turn state for ONE in-flight assistant message at a time and
dedups the trailing `assistant` line by `message.id`.

| `stream_event.event.type` | Required fields | Emitter behaviour |
|---|---|---|
| `message_start` | `message.id` (string) | Open a new in-flight assistant message keyed by `message.id`; if a previous one is still open, defensively close it first. The host AG-UI `messageId` IS `message.id` (TD §3.3). |
| `content_block_start` (`content_block.type === "text"`) | `index` (number) | Lazily emit `TextMessageStart{ messageId: <hostId>, role: "assistant" }` if not already opened; track the text block under `index`. |
| `content_block_start` (`content_block.type === "tool_use"`) | `index`, `content_block.id`, `content_block.name` | Lazily emit `TextMessageStart` for the host (so `parentMessageId` resolves), then emit `ToolCallStart{ toolCallId: content_block.id, toolCallName: content_block.name, parentMessageId: <hostId> }`. |
| `content_block_start` (`content_block.type === "thinking"`) | `index` | Lazily emit `TextMessageStart` for the host. No dedicated Start event for thinking; deltas ride on `Custom`. |
| `content_block_delta` (`delta.type === "text_delta"`) | `index`, `delta.text` | If the indexed block is an open text block, emit `TextMessageContent{ messageId: <hostId>, delta: delta.text }` (skip empty strings). |
| `content_block_delta` (`delta.type === "input_json_delta"`) | `index`, `delta.partial_json` | If the indexed block is an open tool block, emit `ToolCallArgs{ toolCallId, delta: delta.partial_json }` (skip empty). |
| `content_block_delta` (`delta.type === "thinking_delta"`) | `delta.thinking` | Emit `Custom{ name: "thinking", value: { messageId: <hostId>, delta: delta.thinking } }` (skip empty). |
| `content_block_stop` (text block) | `index` | Forget the index. **Do NOT** emit `TextMessageEnd` here — text blocks share the host messageId, so multiple `[text, tool, text]` text blocks render as ONE assistant text bubble. The single `TextMessageEnd` is emitted by `message_stop` (or by the dedup path on the trailing full `assistant` line). |
| `content_block_stop` (tool block) | `index` | Emit `ToolCallEnd{ toolCallId }`. |
| `message_stop` | — | Force-close any tools the CLI left open (`ToolCallEnd` each); if the host was opened, emit `TextMessageEnd{ messageId: <hostId> }`; clear in-flight state. |

**Empirical quirk — defensive terminator**: claude `2.1.112` does NOT
always emit `content_block_stop` (or `message_stop`) before the trailing
full `assistant` line for a turn. The emitter therefore treats the full
`assistant` line as a defensive terminator AND `message_stop` as an
idempotent close-out: whichever arrives first closes the open blocks,
the second is a no-op.

### 4.3 Whole-message mode — `assistant` line → AG-UI

When `--include-partial-messages` is OFF, OR as the trailing dedup line
in partial-message mode:

- If a `message_start` already seeded an in-flight host with the same
  `message.id`, the emitter treats the `assistant` line as a redundant
  terminator and just calls the same close-out path as `message_stop`
  (no re-emission of content events).
- Otherwise, the emitter walks `message.content` in **source order** and
  unrolls each block:
  - `text` → lazily open the host (one `TextMessageStart{ role:"assistant" }`),
    then `TextMessageContent{ delta: block.text }`.
  - `thinking` → lazily open the host, then `Custom{ name:"thinking",
    value:{ messageId:<hostId>, delta: block.thinking } }`.
  - `tool_use` → lazily open the host, then `ToolCallStart` +
    `ToolCallArgs{ delta: JSON.stringify(block.input) }` + `ToolCallEnd`.

  After walking all blocks, if the host was opened, emit
  `TextMessageEnd{ messageId: <hostId> }`. The "lazy open the host on the
  first relevant block of any kind" rule is what guarantees a tool-only
  or thinking-only assistant message still gets a bracketing
  `TextMessageStart` / `TextMessageEnd` pair (with zero
  `TextMessageContent` between them — see TD §6.3).

### 4.4 Parser policy

- The parser is **defensive**, not exhaustive. Only the fields used above are
  typed (`type`, `subtype`, `message.content`, `result`, etc.). Unknown
  fields/lines are passed through to the JSONL log untouched.
- Partial JSON across line buffers: handled by accumulating decoded bytes
  into a buffer, splitting on `\n`, keeping the trailing partial line for
  the next read (per Bun.spawn line-by-line pattern, verified via
  https://bun.com/docs/api/spawn).
- Line size cap: 16MB (defensive; reject and emit `RunError` if exceeded).

---

## 5. Process spawning

### 5.1 Command construction

```ts
Bun.spawn(
  [
    process.env.CLAUDE_BIN ?? "claude",
    "--print",
    "--verbose",
    "--output-format=stream-json",
    "--input-format=stream-json",
    "--dangerously-skip-permissions",
    "--include-partial-messages",
    ...(env.CLAUDE_MODEL ? ["--model", env.CLAUDE_MODEL] : []),
    ...(session.id ? ["--session-id", session.id] : []),
  ],
  {
    cwd: session.cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      // intentionally pass through; no secret scrubbing for v0.1 single-user
    },
  }
);
```

- `--include-partial-messages` provides token-level deltas; without it
  the assistant message arrives as one big lump (verified empirically in
  the live `claude` test during environment verification).
- `--input-format=stream-json` lets us write subsequent user turns as
  stream-json lines into the same long-running process. v0.1 starts a
  **new** subprocess per turn instead, because the long-running mode adds
  cancel-mid-turn complications and the cold-start hit is acceptable
  (~300ms in the live test). Documented as TD-FOLLOWUP-1: revisit
  long-running spawn in v0.2 once the LOC budget allows the extra
  state-machine complexity.

### 5.2 Per-turn lifecycle

1. `POST /api/sessions/:id/messages` → backend takes the user text, emits
   the user-message AG-UI events into the SSE channel, writes the turn id
   into the session, then `Bun.spawn`s `claude` with the user text passed
   as the positional `prompt` argument (first turn) or via stdin
   (subsequent turns; see TD-FOLLOWUP-1 — for v0.1 we always pass the
   prompt arg and don't reuse the subprocess).
2. The reader loop pumps stdout lines through `parser` → `agui` → SSE.
3. On `result` line, the loop completes; `await proc.exited` ensures
   cleanup; emit `RunFinished`.
4. On `POST /api/sessions/:id/cancel`, send SIGTERM, wait 2s, send SIGKILL.

### 5.3 Single-session lock

`server/sessions.ts` exposes `acquire(cwd) → session | conflict` and
`release(id)`. `acquire` is synchronous on the in-memory map; if a session
is already present, returns `{ kind: "conflict", existing: id }`.

---

## 6. Frontend runtime — assistant-ui ExternalStoreRuntime

### 6.1 Hook contract

```ts
// web/runtime/useAgentShellRuntime.ts
export function useAgentShellRuntime(opts: { sessionId: string }) {
  // 1. internal state: messages: ThreadMessage[], isRunning: boolean
  // 2. EventSource on /api/sessions/:id/events; reducer dispatches AG-UI
  //    events into messages updates (immutable)
  // 3. onNew(append): POST /api/sessions/:id/messages; setIsRunning(true)
  // 4. onCancel: POST /api/sessions/:id/cancel
  // 5. returns useExternalStoreRuntime({ messages, convertMessage,
  //    isRunning, onNew, onCancel })
}
```

### 6.2 Internal `ThreadMessage` shape — ordered-parts model

The TD originally specified a bucket model
(`{ text, thinking?, toolCalls, isComplete }`). T4 (VIB-102) replaced
that with an **ordered-parts** model after CODEX peer review flagged it
as a round-1 MAJOR finding: the backend emitter explicitly preserves
interleaved `[text, tool, text, …]` source order on the wire (see
`server/agui.ts` — its inline comment mandates "interleaved text/tool
ordering is a render-layer signal and must not be reshuffled into
text-then-tool buckets"). A bucket model discards that signal. The same
review surfaced that `isComplete: boolean` lost terminal-status
semantics — a `RunError` left the bubble looking "running" while the
thread was idle, and a cancelled run mapped to `complete` instead of
assistant-ui's `incomplete{cancelled}`. Both fixed by the per-message
`MessageTerminalStatus` discriminator below.

The empirical authority is `experiments/agent-shell/web/runtime/types.ts`,
copied verbatim:

```ts
// ─── Per-message terminal status ────────────────────────────────────────
export type MessageTerminalStatus =
  | { type: 'running' }
  | { type: 'complete'; reason: 'stop' | 'unknown' }
  | { type: 'incomplete'; reason: 'cancelled' | 'error'; error?: string };

// ─── Ordered assistant content parts ────────────────────────────────────
export type TextPart = { type: 'text'; text: string };

export type ThinkingPart = { type: 'thinking'; thinking: string };

export type ToolCallPart = {
  type: 'tool-call';
  toolCallId: string;
  toolCallName: string;
  argsJson: string;
  result?: string;
};

export type AssistantPart = TextPart | ThinkingPart | ToolCallPart;

// ─── Messages ───────────────────────────────────────────────────────────
export type UserMessage = {
  id: string;
  role: 'user';
  text: string;
};

export type AssistantMessage = {
  id: string;
  role: 'assistant';
  parts: AssistantPart[];
  status: MessageTerminalStatus;
};

export type ThreadMessage = UserMessage | AssistantMessage;

// ─── Top-level reducer state ────────────────────────────────────────────
export type RuntimeState = {
  messages: ThreadMessage[];
  isRunning: boolean;
  currentRunId?: string;
  lastError?: string;
};
```

Key invariants:

- **Source order preserved**: `parts` is appended to in the order events
  arrive. Consecutive deltas of the same kind extend the LAST part of
  that kind; a delta of a different kind (or a tool call) opens a new
  part. So a wire sequence `text → tool → text → thinking` produces 4
  parts in that order, not bucketed by kind.
- **Per-message terminal status**: `status` flips ONLY on `RunFinished`
  / `RunError`, never on `TextMessageEnd`. Mapped 1:1 onto assistant-ui's
  `MessageStatus` so T5/T6 don't have to reinterpret. T5 reads
  `status.type === 'running'` to drive streaming-thinking visibility
  (see T5 spec, rule F).
- **Top-level `isRunning`** is a thread-level "is a turn in progress?"
  flag, separate from per-message status. Driven by `RunStarted` /
  `RunFinished` / `RunError`. The composer reads it to decide whether
  to disable the input.

### 6.3 Reducer rules (AG-UI event → state update)

`applyAgUiEvent(state, event) → state` is a pure function. The hook
owns the React state; the reducer owns the rules. All updates are
immutable so React's reference-equality detection sees changes correctly.
Empirical authority: `experiments/agent-shell/web/runtime/reducer.ts`.

| Event | Rule |
|---|---|
| `RunStarted{runId:'session-init'}` | **Carve-out**: record `currentRunId` for diagnostics, but DO NOT flip `isRunning` and DO NOT clear `lastError`. The backend emits this synthetic init event as the FIRST replay event on every new SSE connection (TD §3.2 + STORY-01 Scenario 4); without the carve-out the composer would land disabled on every page load. |
| `RunStarted` (real `turn-*` runId) | Set `isRunning = true`, record `currentRunId`, clear stale `lastError`. |
| `RunFinished{success}` | Set the most-recent still-running assistant message's `status = { type: 'complete', reason: 'stop' }`; clear `isRunning` + `currentRunId`. |
| `RunFinished{cancelled}` | Set `status = { type: 'incomplete', reason: 'cancelled' }`; clear `isRunning` + `currentRunId`. |
| `RunError` | Set `status = { type: 'incomplete', reason: 'error', error: <msg> }`; set top-level `lastError`; clear `isRunning` + `currentRunId`. |
| `TextMessageStart{role:'user'}` | Push `{id, role:'user', text:''}`. Idempotent — duplicate Start events for the same id are a no-op (handles SSE replay). |
| `TextMessageStart{role:'assistant'}` | Push `{id, role:'assistant', parts:[], status:{type:'running'}}`. Idempotent. |
| `TextMessageContent` | For user messages, append `delta` to the bare `text` field. For assistant messages, append `delta` to the LAST text part of `parts`, or push a new text part if the last part isn't text. |
| `TextMessageEnd` | **No-op**. Close is idempotent and the turn-finished signal is `RunFinished` — see Rule C below. |
| `ToolCallStart` | Push a fresh `tool-call` part onto the parent assistant message identified by `parentMessageId`. If the parent is missing, lazy-create an empty assistant message keyed by `parentMessageId` (defensive against any ordering bug in the emitter). |
| `ToolCallArgs` | Append `delta` to the matching tool's `argsJson`. |
| `ToolCallEnd` | **No-op**. Args are already accumulated; the close marks "no more deltas" but doesn't change renderable state. |
| `ToolCallResult` | Set `result` on the matching tool part. |
| `Custom { name: 'thinking', value: { messageId, delta } }` | Append `delta` to the LAST thinking part of the assistant message identified by `value.messageId`, creating a new thinking part if the last part isn't thinking. Lazy-create an empty assistant message if missing. |
| `Custom { name: 'run_cancelled' }` | No state change — the following `RunFinished{cancelled}` does the work. |
| `Custom { name: 'backend_reloaded' }` (or any other `Custom` name) | No state change in v0.1; T5/T6 may surface a banner. |

#### Rule C — empty `TextMessage` envelopes are valid

Tool-only or thinking-only assistant messages still emit
`TextMessageStart` + `TextMessageEnd` with **zero** `TextMessageContent`
between them (the emitter opens the host lazily on the first relevant
content block of any kind — text, tool, or thinking — so that
`ToolCallStart.parentMessageId` always resolves to an already-emitted
assistant message; see §3.3 + §4.2).

The reducer MUST keep the assistant message visible in this case. Do
NOT conflate "rendered text === ''" with "drop the message" — the
ordered `parts[]` may be `[tool-call(...)]` or `[thinking(...)]` only,
and that is the renderable state. Likewise, `TextMessageEnd` does not
flip per-message status; status stays `{ type: 'running' }` until
`RunFinished` / `RunError` arrives, because an assistant turn may
continue with more `TextMessageStart` / `ToolCall*` blocks.

#### Carve-out — private `__clearLastError` reducer action

The reducer also accepts one non-AG-UI action:

```ts
export type ReducerAction = AgUiEvent | { type: '__clearLastError' };
```

`__clearLastError` is dispatched by the hook's 5-second cleanup timer
to drop a stale `RunError` banner without escaping into a separate
React `useState`. Keeping it as a reducer action preserves
`applyAgUiEvent`'s pure-functional shape — `lastError` lives on the
reducer state and is only mutated through the reducer.

### 6.4 `convertMessage`: ThreadMessage → ThreadMessageLike

The reducer's `parts` array is mapped to assistant-ui content parts in
the **same order**. Each `AssistantPart` translates 1:1:

- `TextPart { type: 'text', text }` → built-in `{ type: 'text', text }`.
- `ThinkingPart { type: 'thinking', thinking }` → custom
  `{ type: 'data-thinking', data: { thinking } }`, rendered by
  `<ThinkingDetails/>` (T5).
- `ToolCallPart { type: 'tool-call', … }` → custom
  `{ type: 'data-tool-call', data: { toolCallId, toolCallName, argsJson, result } }`,
  rendered by `<ToolCard/>` (T5).

User messages map to a single `{ type: 'text', text }` part.

The per-message terminal `status` is mapped 1:1 onto assistant-ui's
`MessageStatus` so the composer can render an "(interrupted)" or
"(error)" affordance from the same code path. The custom `data-*`
prefix follows assistant-ui's documented convention for app-level
custom message parts (verified via
https://www.assistant-ui.com/docs/runtimes/custom/external-store).

### 6.5 Why not message branching / setMessages in v0.1

`setMessages` is intentionally **not** wired; without it, edit-and-rerun
and branching are disabled. Saves ~50 SLOC of branch reconciliation logic.
Documented as TD-FOLLOWUP-2.

---

## 7. Storage

### 7.1 In-memory

`server/sessions.ts` keeps a single mutable `currentSession: Session |
undefined`. Multi-session map is **not** introduced in v0.1 — direct field
keeps the LOC budget tight.

### 7.2 JSONL session log

Append-only file at `experiments/agent-shell/.sessions/<id>.jsonl`. Each
line:

```jsonc
{"t": 1715168400123, "kind": "session_started", "cwd": "..."}
{"t": 1715168400125, "kind": "cli_line", "line": <raw line as parsed obj>}
{"t": 1715168400127, "kind": "agui_event", "event": <agUiEvent>}
{"t": 1715168400500, "kind": "session_ended", "outcome": "success"}
```

Buffered writes via `Bun.file(path).writer()` flushed on every event (KISS;
acceptable perf at v0.1 scale).

### 7.3 Cleanup

A 30s tick removes `currentSession` if SSE has been disconnected for ≥ 15
min and no message is in flight. JSONL files are not cleaned up; user
deletes by hand. `.sessions/` is gitignored.

---

## 8. Trade-offs and explicitly rejected alternatives

| Option | Why rejected for v0.1 |
|---|---|
| Rust backend (axum + tokio) | Defeats the purpose. The whole epic exists to test whether Rust complexity is earned for these two concerns; v0.1 is the no-Rust answer. |
| SQLite (via `bun:sqlite`) | JSONL + in-memory map is simpler, smaller, and sufficient for single-session v0.1. SQLite returns in v0.2 if multi-session is needed. |
| `@ag-ui/server` framework or `@ag-ui/client` package | Adds dependency surface for an event vocabulary that we already define in `shared/agui-types.ts`. Hono `streamSSE` + a 30-line emit helper is enough. |
| WebSocket transport | SSE is sufficient for server→client; client→server uses `POST` (also simpler than a duplex protocol). The v0.1 budget cannot afford the WS-vs-SSE bikeshed. AG-UI explicitly supports SSE, so no protocol regression. |
| Long-running `claude` subprocess + stream-json input mode | Complicates cancel semantics (need to send a `cancel` line vs. just kill the process). v0.1 spawns per turn; v0.2 may revisit (TD-FOLLOWUP-1). |
| Adopting AG-UI Reasoning* events for thinking blocks | More moving parts in the frontend reducer + bigger event surface. v0.1 routes thinking through `Custom`. v0.2 promotes (TD-FOLLOWUP-3). |
| TanStack Virtual or any virtualization | v0.1 caps practical session size at ~500 entries. assistant-ui's built-in viewport is sufficient. Acceptable per `chat-rendering-layer-spike.md` Phase 6 v0.1 scope. |
| Edit-and-rerun, branching, fork | Out of v0.1 per VIB-98. Saves ~50 SLOC + a `setMessages` impl. |
| Touching VK code | Out of scope. The spike is a fresh greenfield; comparing two full implementations is the whole point. |
| Auth / TLS | Localhost-only is the locked stance. |
| Worktree management | Spawn-in-CWD per VIB-98. |

---

## 9. Risks (TD-level) and mitigations

| Risk | Mitigation |
|---|---|
| Bun is not installed on the dev host (verified absent on this machine) | T1 documents Bun install (`curl -fsSL https://bun.sh/install \| bash`) and pins a minimum Bun version in `package.json`'s `engines` |
| Claude stream-json schema drifts between minor versions | Defensive parser (§4.4) + the JSONL log captures untyped raw lines, so a schema bump becomes a parser-only change |
| Hono `streamSSE` may buffer behind a proxy — but v0.1 is localhost only | None needed; documented in T8 runbook ("don't put behind nginx until v0.2") |
| `--include-partial-messages` produces high event volume; Bun WS/SSE buffer pressure | If a 1-min run triggers backpressure, T6 adds a per-message coalesce: rAF-batched `TextMessageContent` deltas (≤16ms wall-clock window). Optional in v0.1; mandatory if observed |
| `--session-id` conflict with claude's session-persistence dir | Use `--no-session-persistence` to avoid polluting `~/.claude/sessions`; v0.1 owns its JSONL log entirely |
| `cloc` overshoots the 2000 baseline | **Posture relaxed (VIB-107 H)**: report the figure in T8's side-by-side runbook for comparison vs. VK; do not fail the build. Investigate optimisations only if quality issues correlate with the overshoot. |

---

## 10. TD-FOLLOWUPs (deferred work; not v0.1)

- **TD-FOLLOWUP-1**: Long-running `claude` subprocess + stream-json stdin
  for multi-turn (avoids per-turn cold start; needs cancel-protocol design).
- **TD-FOLLOWUP-2**: `setMessages` + edit-and-rerun + branching via
  assistant-ui `BranchPickerPrimitive`.
- **TD-FOLLOWUP-3**: Promote thinking from `Custom` to AG-UI
  `ReasoningMessage*` events; aligns with multi-CLI plans.
- **TD-FOLLOWUP-4**: Multi-session UI (sidebar list, `currentSession` →
  `Map<id, Session>`).
- **TD-FOLLOWUP-5**: Token-usage gauge fed by AG-UI `Custom { name:"usage" }`
  events derived from `claude` `result.usage`.
- **TD-FOLLOWUP-6**: Multi-CLI adapter interface (`Spawner`); first
  candidate: Codex CLI.
- **TD-FOLLOWUP-7**: HITL approvals via AG-UI `RunFinished{outcome:
  interrupt}` + assistant-ui interrupt UI.
- **TD-FOLLOWUP-8**: SQLite session store (resume-by-id across restarts).
- **TD-FOLLOWUP-9**: Worktree spawn (mirror VK's worktree manager).
- **TD-FOLLOWUP-10**: Tool-call detail pane / drawer for inspecting full
  args/output of any tool call (similar to VK's separate pane).
  User-deferred to v0.2 (2026-05-09): "I'd like to look into tool calls
  somehow, similar to VK's separate pane for tool-call details — but
  not necessary for now."
- **TD-FOLLOWUP-11**: Extract `useStreamingDisclosure(isRunning)` hook
  if streaming-collapsible UX recurs (e.g., tool-card auto-expand while
  running). The render-time guarded-`setState` pattern in
  `web/components/ThinkingDetails.tsx` is the canonical reference; see
  T5 spec § Gotchas.

Each gets its own VK issue when v0.2 planning starts; not created now.

---

## 11. Verification plan

The following must all be green before VIB-98 closes:

1. T1–T8 acceptance criteria met (per task specs).
2. `cloc` figure **recorded** (not gated) in T8's side-by-side runbook.
   The 500–2000 figure is a **comparison baseline** vs. VK, not a hard
   gate (VIB-107 H). User stance: "I wouldn't be too obsessed about
   [LOC]. The line-of-code constraint was for comparison with the
   reference implementation. Even if it ends up larger, we can compare
   and see whether it's of any value or anything that can be optimized.
   Don't obsessively minimize at the cost of code quality or feature
   quality." If the figure overshoots, note it in the runbook and use
   it as a prompt for an optimisation discussion — not a build failure.
3. T7 Playwright spec passes against the committed fixture.
4. T8 runbook walkthrough produces a "useful enough" subjective rating
   from the user.
5. `bun run check` (TS strict) and `bun run lint` (eslint) pass at the
   `experiments/agent-shell/` root.

No upstream `cargo` / `pnpm run check` is required for this POC because
nothing under `experiments/agent-shell/` participates in the workspace
build.
