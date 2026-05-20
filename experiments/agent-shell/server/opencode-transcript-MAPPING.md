# `opencode` JSONL → AG-UI event mapping

VIB-196 — implement `opencode-transcript.ts` so the OpenCode executor
produces a UI turn that is **structurally equivalent to a Claude turn**
(tool cards, intermediate text, thinking-when-present).

This document captures the side-by-side comparison of OpenCode's event
shape and Claude's `stream_event` family. It is the contract for
`opencode-transcript.ts` and the regression fixtures in
`test/fixtures/opencode/`.

## TL;DR

`opencode-transcript.ts` does **not** emit AG-UI events directly. It
synthesises Claude-shaped JSONL (`stream_event` + `user` line types),
feeds those into the existing `parser.parseLine` → `Emitter` pipeline,
and the Emitter produces AG-UI events identically to a real Claude
turn. The seam is one layer below the executor adapter so tool-card
aggregation, context-usage handling, and reducer rules all stay shared.

The OpenCode adapter is **simpler** than the agy adapter because:

1. OpenCode writes JSONL directly to stdout — no transcript-tail
   discovery layer required (`stdoutStreamSource` is sufficient; in
   practice the adapter inlines the line-buffer loop in
   `spawn-opencode.ts`).
2. OpenCode bundles tool input and output in a single `tool_use` event
   (`state.status === "completed"`) — no positional FIFO correlation of
   dispatch lines to result lines.

## Source-of-truth references

- Claude → AG-UI mapping: `experiments/agent-shell/server/agui.ts`
  (`Emitter.handleStreamEvent` + `handleUserLine`).
- agy mapping (sibling pattern): `agy-transcript-MAPPING.md` adjacent
  to this file.
- OpenCode event shape: live probes (2026-05-20) against `openai/gpt-5.4-mini`,
  archived verbatim under `experiments/agent-shell/test/fixtures/opencode/`:
  - `real-text-tool.jsonl` — multi-tool turn (text commentary + glob
    tool_use + text final_answer)
  - `real-thinking.jsonl` — `--thinking` reasoning event (single-turn,
    reasoning + final_answer text)

## Claude streaming event vocabulary (target)

See `agy-transcript-MAPPING.md` § "Claude streaming event vocabulary"
for the full table — it is identical here.

The key event families we synthesise:

| Stream-json line | AG-UI emission (via `Emitter`) |
|---|---|
| `stream_event { message_start { id } }` | Seeds `hostId`, opens lazily |
| `stream_event { content_block_start { tool_use, id, name }, index }` | `ToolCallStart { toolCallId, toolCallName, parentMessageId }` |
| `stream_event { content_block_start { text }, index }` | (opens host lazily) |
| `stream_event { content_block_start { thinking }, index }` | (opens host lazily) |
| `stream_event { content_block_delta { text_delta, text }, index }` | `TextMessageContent { messageId, delta }` |
| `stream_event { content_block_delta { input_json_delta, partial_json }, index }` | `ToolCallArgs { toolCallId, delta }` |
| `stream_event { content_block_delta { thinking_delta, thinking }, index }` | `Custom { name:"thinking", value:{ messageId, delta } }` |
| `stream_event { content_block_stop { index } }` (tool) | `ToolCallEnd { toolCallId }` |
| `stream_event { message_stop }` | `TextMessageEnd { messageId }` |
| `user { content:[ { tool_result, tool_use_id, content } ] }` | `ToolCallResult { toolCallId, content, role:"tool" }` |
| `result { subtype:"success" }` | `RunFinished { outcome:"success" }` |
| `result { subtype:"error", result, is_error }` | `RunError { message, code }` |

## OpenCode JSONL vocabulary (source)

`opencode run --format json` writes one line per event to stdout:

```ts
interface OpencodeLine {
  type: "step_start" | "text" | "reasoning" | "tool_use" | "step_finish";
  timestamp: number;
  sessionID: string;
  part: OpencodePart;
}
```

Observed event types (from the live probes):

| `type` | `part.type` | Meaning | UI surface? |
|---|---|---|---|
| `step_start` | `"step-start"` | Opens a new model step (one per LLM round-trip; multi-tool turns produce ≥2 steps) | no — internal bracketing |
| `text` | `"text"` | Visible model text. `part.metadata.<provider>.phase ∈ { "commentary", "final_answer" }` | **yes — text bubble** |
| `reasoning` | `"reasoning"` | Model thought summary (opt-in via `--thinking`). Whole-text per step | **yes — thinking block** |
| `tool_use` | `"tool"` | Completed tool call. `part.tool`, `part.callID`, `part.state.input`, `part.state.output`, `part.state.status === "completed"` | **yes — tool card (atomic)** |
| `step_finish` | `"step-finish"` | Step ends. `part.reason ∈ { "stop", "tool-calls" }`; `part.tokens` + `part.cost` | no — internal bracketing |
| (unknown future types) | — | Forward-compat — skipped silently | no |

### Important shape facts (from live probe)

- **Stream IS the stdout** — unlike `agy` (side-file transcript) and
  Claude (provider-native stream-json), OpenCode's JSONL flows directly
  to stdout. We consume it with the same line-buffer pattern as
  Claude's stdout consumer.
- **Atomic tool calls** — `tool_use` events carry input AND output
  bundled (`state.input`, `state.output`, `state.status === "completed"`).
  The adapter synthesises BOTH the dispatch triple AND the matching
  `user{tool_result}` from one source event. No FIFO correlation
  needed.
- **`tool_use.callID` is provider-issued and stable** — we forward it
  verbatim as the synthesised `toolCallId` (rather than mint our own
  `opencode-tc-<step>-<i>` like the agy adapter does for its
  uncorrelated ids). This preserves traceability for debugging.
- **Multi-step per turn** — one `opencode run` invocation produces N
  steps for a tool-using turn. Each step has its own `messageID` —
  `step_start.part.messageID` differs across steps even within one
  user turn. The Emitter's reducer rules collapse multiple text blocks
  under one host id into one bubble; multiple host ids produce
  multiple bubbles, matching how the user perceives a multi-step turn.
- **Text events are atomic** — `text.part.text` is the entire content
  for that part (NOT a token-stream delta). We synthesise one
  `text_delta` event per OpenCode `text` part, chunked at
  `MAX_DELTA_CHARS` for parser hygiene.
- **`reasoning` events are atomic** — `reasoning.part.text` is the
  complete thought summary for that step. Per-token streaming is
  available via the OpenCode SDK (`opencode acp`) but out of scope.
- **`step_finish.part.tokens` carries per-step usage** — input,
  output, reasoning, cache (read/write). NOT consumed by the UI today
  (the context-usage gauge tracks Claude's `result.usage` instead). A
  follow-up could surface `tokens.total` for provider-agnostic gauge
  data (vib-196-followup-3).
- **`step_finish.part.cost`** — provider-priced cost per step in USD.
  Available for HOL-661 cost-aware routing (vib-196-followup-6).
- **stderr may contain Bun/Vertex ADC noise** — `MetadataLookupWarning`
  is printed on Vertex auth lookups in sandboxes. Harmless; the
  adapter swallows stderr (drain + 8 KB ring), surfaces it only as
  the `RunError.message` payload on non-zero exit.
- **stdout may have a trailing non-JSON line** — `Shell cwd was reset
  to <path>` printed after the last JSONL line. The parser tolerates
  non-`{`-prefixed lines (skips them) so this is benign.

## Mapping decisions

For each transcript line `L` with a known `type`:

1. **Lazy-open the host message.** On the first content event of the
   turn (`text` / `reasoning` / `tool_use`), emit `stream_event {
   message_start { id: hostId } }` and set
   `state.messageStarted = true`. All subsequent content blocks
   reference the same host id. (Note: OpenCode emits a fresh
   `messageID` on each new step; we keep one host id per HoliChat
   turn to avoid fragmenting the UI bubble unnecessarily — the
   `messageStartLine` we emit uses our own `opencode-<uuid>` host id,
   not OpenCode's per-step ids.)

2. **`step_start`** — no-op. Internal bracketing only; host opens
   lazily on first content event.

3. **`text`** (any phase — `commentary` and `final_answer` are
   treated identically):
   - `content_block_start { text, index: N }`
   - `content_block_delta { text_delta, text, index: N }` (one delta
     per `MAX_DELTA_CHARS` slice)
   - `content_block_stop { index: N }`
   - Multiple text blocks under one host id collapse into one bubble
     via the Emitter's reducer rules.

4. **`reasoning`** (opt-in via wrapper's `--thinking` flag):
   - `content_block_start { thinking, index: N }`
   - `content_block_delta { thinking_delta, thinking, index: N }` (one
     per slice)
   - `content_block_stop { index: N }`

5. **`tool_use`** (only when `part.state.status === "completed"`):
   - `toolCallId = part.callID ?? "opencode-tc-<idx>-<ts>"` (callID
     is always present in live probes; fallback is defensive)
   - `content_block_start { tool_use, id: toolCallId, name: part.tool, index: N }`
   - `content_block_delta { input_json_delta, partial_json: JSON.stringify(part.state.input), index: N }`
   - `content_block_stop { index: N }`
   - **Paired immediately** with the result:
     ```json
     {
       "type": "user",
       "message": {
         "content": [{
           "type": "tool_result",
           "tool_use_id": "<toolCallId>",
           "content": "<truncated state.output>"
         }]
       }
     }
     ```
   - `content` is truncated to `MAX_TOOL_RESULT_CHARS` (~256 KiB) with
     a `[…truncated]` suffix. The UI tool card supports collapse/expand
     for long bodies.
   - If `part.state.output` is non-string (object), we `JSON.stringify`
     it. Most tools (`read`, `glob`, `bash`, `edit`, ...) return
     strings; this fallback is forwards-compat.

6. **`step_finish`** — no per-step emission. The terminal close in
   `synthesiseOpencodeStream` (in `spawn-opencode.ts`) emits
   `message_stop` + the appropriate `result/success | error` line
   based on the subprocess exit code.

7. **Unknown event types** (forward-compat) — skipped silently. If
   OpenCode adds new event types (e.g. `question.asked` per VIB-187),
   they fall through here without breaking the turn. A future
   iteration could surface `question.asked` as an approval-request
   `Custom` event (vib-196-followup-4).

8. **Schema mismatch.** If a line is malformed JSON or lacks `type` /
   `part`, the parser sets `incompatibleSchema = true` and stops
   emitting for the rest of the turn (graceful degradation — the
   route layer's terminal-close logic still produces a `result/error`
   from the stderr tail).

## Structural equivalence checklist (UI-level)

After this adapter ships, an OpenCode turn through HoliChat should
produce:

- [x] One tool card per `tool_use` event, default-collapsed, expandable
      on click — exactly like Claude's `tool_use` blocks (because we
      emit the same `ToolCallStart` / `ToolCallArgs` / `ToolCallEnd` /
      `ToolCallResult` event sequence).
- [x] Per-step "thinking" surface (when present) via the same
      `Custom { name: "thinking" }` events Claude uses (`--thinking`
      flag opt-in via env or future per-turn override).
- [x] Intermediate text (commentary phase) rendered as it lands
      between tool calls.
- [x] Final answer text rendered at end-of-turn under the same host
      bubble.
- [x] `RunFinished{success}` on terminal `step_finish` + process
      exit 0.
- [x] `RunError` on non-zero exit OR exit 0 with empty stream
      (silent-failure detection per VIB-196 wisdom point #7).
- [x] Cancel suppresses terminal `result` lines (no late
      `result/success` after SIGTERM).
- [x] Claude executor path UNCHANGED — the wiring only adds an
      additional `case 'opencode':` to `spawn.ts`'s dispatch; the
      Claude default path doesn't route through opencode's parseLine.
- [x] agy executor path UNCHANGED — same reasoning.

## Out of scope (followups — see VIB-196 issue body §"NOT in scope")

- **vib-196-followup-1** — multi-turn resume (`--continue` /
  `--session <id>`). Requires capturing OpenCode's `sessionID` from
  the first event and threading it back on the next spawn (mirrors
  VIB-128 resume-flag flip for Claude).
- **vib-196-followup-2** — MCP passthrough. Forward HoliCode MCP
  configs to OpenCode via `opencode mcp` subcommand.
- **vib-196-followup-3** — surface `step_finish.part.tokens.total` in
  the context-usage gauge (provider-agnostic; mirrors Claude's
  `result.usage` consumption).
- **vib-196-followup-4** — `question.asked` SDK event surface for
  approvals UI parity (VIB-187 signal).
- **vib-196-followup-5** — `opencode serve` long-lived HTTP server
  (latency + cancellation + native session resume).
- **vib-196-followup-6** — cost-aware routing using
  `step_finish.part.cost` (HOL-661 follow-up).
- **vib-196-followup-7** — provider-grouped model picker labels
  (VIB-197 executor picker UI).
