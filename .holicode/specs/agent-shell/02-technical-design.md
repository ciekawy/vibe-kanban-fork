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
| Total v0.1 SLOC (TS+TSX, excl. fixtures, generated, lockfiles) | 500–2000 | `cloc experiments/agent-shell --not-match-d='node_modules\|.sessions'` after T7 |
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
  compatibility, see §3.3 example).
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

### 3.3 Concrete SSE example (one assistant turn with one tool call)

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
top-level `type` values (verified empirically; see VIB-98 sub-issue T2 for
the parser's typed schema):

| stream-json line | AG-UI emission |
|---|---|
| `{type:"system",subtype:"init", session_id, model, ...}` | none (ignored; logged to JSONL only) |
| `{type:"assistant", message:{content:[{type:"text", text:"…"}], ...}}` (full message; `--include-partial-messages` off) | one `TextMessageStart` + one `TextMessageContent` (whole text as one delta) + one `TextMessageEnd` |
| `{type:"assistant", message:{content:[{type:"text_delta", text:"…"}], ...}}` (with `--include-partial-messages`) | one `TextMessageContent` per delta; `Start`/`End` bracket the run as detected by content `index` transitions |
| `{type:"assistant", message:{content:[{type:"thinking", thinking:"…"}], ...}}` | `Custom { name:"thinking", value:{ messageId, delta:"…" } }` |
| `{type:"assistant", message:{content:[{type:"tool_use", id, name, input}, ...], ...}}` | `ToolCallStart` + `ToolCallArgs` (JSON.stringify(input)) + `ToolCallEnd` |
| `{type:"user", message:{content:[{type:"tool_result", tool_use_id, content}, ...], ...}}` (tool result is **echoed back as a user message** by claude) | `ToolCallResult { toolCallId: tool_use_id, content: <string-coerced>, role: "tool" }` |
| `{type:"rate_limit_event", rate_limit_info:{...}}` | none in v0.1 (logged only) |
| `{type:"result", subtype:"success", ...}` | `RunFinished { runId, outcome: { type: "success" } }` |
| `{type:"result", subtype:"error_max_turns"\|"error_during_execution"\|...}` | `RunError { message: <result.result string or stderr tail>, code: <subtype> }` |

### 4.1 Parser policy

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

### 6.2 Internal `ThreadMessage` shape

```ts
type ThreadMessage =
  | { id; role: "user"; text: string }
  | {
      id;
      role: "assistant";
      text: string;          // accumulated text deltas
      thinking?: string;     // accumulated Custom thinking deltas
      toolCalls: ToolCallDisplay[];
      isComplete: boolean;
    };

type ToolCallDisplay = {
  toolCallId; toolCallName; argsJson: string; result?: string;
};
```

### 6.3 Reducer rules (AG-UI event → state update)

- `RunStarted` → set `isRunning = true`; ensure a turn id is recorded.
- `TextMessageStart{role:"user"}` → push `{id, role:"user", text:""}`.
- `TextMessageStart{role:"assistant"}` → push `{id, role:"assistant", text:"",
  toolCalls:[], isComplete:false}`.
- `TextMessageContent` → append `delta` to the matching message's `text`.
- `TextMessageEnd` → for assistant messages, leave `isComplete=false` until
  `RunFinished` (the assistant turn may continue with more
  `TextMessageStart`/`ToolCall*` blocks).
- `ToolCallStart` → push entry into the parent assistant message's
  `toolCalls`.
- `ToolCallArgs` → append `delta` to the matching `argsJson`.
- `ToolCallResult` → set `result` on the matching `toolCalls` entry.
- `Custom { name:"thinking", value:{ messageId, delta } }` → append to the
  matching assistant message's `thinking`.
- `RunFinished` → mark the most recent assistant message `isComplete=true`;
  set `isRunning=false`.
- `RunError` → as `RunFinished` plus push a system-style "error" line into a
  toaster (or a small banner above the composer).

### 6.4 `convertMessage`: ThreadMessage → ThreadMessageLike

User → trivial text part. Assistant → `[ {type:"text", text}, ...toolCalls
mapped to {type:"tool-call", toolCallId, toolName, args, result} parts,
optionally a {type:"data-thinking", data:{thinking}} custom part rendered
by `<ToolCard/>` and a `<ThinkingDetails/>` sibling]`.

The custom `data-thinking` part type follows assistant-ui's documented
`data-*` prefix convention for app-level custom message parts (verified via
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
| Claude stream-json schema drifts between minor versions | Defensive parser (§4.1) + the JSONL log captures untyped raw lines, so a schema bump becomes a parser-only change |
| Hono `streamSSE` may buffer behind a proxy — but v0.1 is localhost only | None needed; documented in T8 runbook ("don't put behind nginx until v0.2") |
| `--include-partial-messages` produces high event volume; Bun WS/SSE buffer pressure | If a 1-min run triggers backpressure, T6 adds a per-message coalesce: rAF-batched `TextMessageContent` deltas (≤16ms wall-clock window). Optional in v0.1; mandatory if observed |
| `--session-id` conflict with claude's session-persistence dir | Use `--no-session-persistence` to avoid polluting `~/.claude/sessions`; v0.1 owns its JSONL log entirely |
| `cloc` says we overshot 2000 SLOC | Pre-merge gate in T7 acceptance: report `cloc` figure; if > 2000, file a follow-up to simplify before T8 lands |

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

Each gets its own VK issue when v0.2 planning starts; not created now.

---

## 11. Verification plan

The following must all be green before VIB-98 closes:

1. T1–T8 acceptance criteria met (per task specs).
2. `cloc` figure recorded in T8 runbook within 500–2000 range.
3. T7 Playwright spec passes against the committed fixture.
4. T8 runbook walkthrough produces a "useful enough" subjective rating
   from the user.
5. `bun run check` (TS strict) and `bun run lint` (eslint) pass at the
   `experiments/agent-shell/` root.

No upstream `cargo` / `pnpm run check` is required for this POC because
nothing under `experiments/agent-shell/` participates in the workspace
build.
