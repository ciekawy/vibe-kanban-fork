# `agy` transcript → AG-UI event mapping

VIB-194 — rewrite `agy-transcript.ts` so the agy executor produces a UI
turn that is **structurally equivalent to a Claude turn** (tool cards,
intermediate text, sporadic thinking).

This document captures the side-by-side comparison of the two event
shapes and the mapping decisions we make to bridge them. It is the
contract for the rewrite in `agy-transcript.ts` and the regression
fixtures in `test/fixtures/agy/`.

## TL;DR

`agy-transcript.ts` does **not** emit AG-UI events directly. It
synthesises Claude-shaped JSONL (`stream_event` + `user` line types),
feeds those into the existing `parser.parseLine` → `Emitter` pipeline,
and the Emitter produces AG-UI events identically to a real Claude
turn. The seam is one layer below the executor adapter so tool-card
aggregation, context-usage handling, and reducer rules all stay shared.

## Source-of-truth references

- Claude → AG-UI mapping: `experiments/agent-shell/server/agui.ts`
  (`Emitter.handleStreamEvent` + `handleUserLine`).
- agy transcript shape: live probes (2026-05-20) on two real sessions:
  - `~/.gemini/antigravity-cli/brain/f592e6e3-…` (79 events, 37 tool
    calls, 12 thinking) — rich-thinking regression.
  - `~/.gemini/antigravity-cli/brain/643def8a-…` (33 events, 15 tool
    calls, 0 thinking) — zero-thinking regression.
- Both are copied verbatim into
  `test/fixtures/agy/real-rich-thinking.transcript.jsonl` and
  `test/fixtures/agy/real-zero-thinking.transcript.jsonl` (under
  `experiments/agent-shell/test/fixtures/agy/`).

## Claude streaming event vocabulary (target)

A Claude `--include-partial-messages` turn produces one assistant
message per turn, modelled as a sequence of indexed *content blocks*:

| Stream-json line | AG-UI emission (via `Emitter`) |
|---|---|
| `stream_event { message_start { id } }` | Seeds `hostId`, opens lazily |
| `stream_event { content_block_start { tool_use, id, name }, index }` | `ToolCallStart { toolCallId, toolCallName, parentMessageId }` (opens host) |
| `stream_event { content_block_start { text }, index }` | (opens host lazily) |
| `stream_event { content_block_start { thinking }, index }` | (opens host lazily) |
| `stream_event { content_block_delta { text_delta, text }, index }` | `TextMessageContent { messageId, delta }` |
| `stream_event { content_block_delta { input_json_delta, partial_json }, index }` | `ToolCallArgs { toolCallId, delta }` |
| `stream_event { content_block_delta { thinking_delta, thinking }, index }` | `Custom { name:"thinking", value:{ messageId, delta } }` |
| `stream_event { content_block_stop { index } }` (tool) | `ToolCallEnd { toolCallId }` |
| `stream_event { content_block_stop { index } }` (text/thinking) | no-op (deferred to `message_stop`) |
| `stream_event { message_stop }` | `TextMessageEnd { messageId }` |
| `user { content:[ { tool_result, tool_use_id, content } ] }` | `ToolCallResult { toolCallId, content, role:"tool" }` |
| `result { subtype:"success" }` | `RunFinished { outcome:"success" }` |
| `result { subtype:"error", result, is_error }` | `RunError { message, code }` |

Tool result correlation in Claude: each tool dispatch carries a
provider-generated `id` (e.g. `toolu_01…`); the `user`-typed
`tool_result` block references it via `tool_use_id`. The reducer joins
them.

## agy transcript vocabulary (source)

Per the live probes, agy 1.0.0 writes one JSONL line per *step* at
`.system_generated/logs/transcript.jsonl`:

```ts
interface AgyTranscriptLine {
  step_index: number;     // monotonic but may have gaps
  source: "USER_EXPLICIT" | "SYSTEM" | "MODEL";
  type: string;           // see below
  status: "DONE" | …;     // we only act on DONE
  created_at: string;
  content?: string;       // text body — assistant text OR tool result
  thinking?: string;      // sporadic per-step "thought summary"
  tool_calls?: Array<{ name: string; args: Record<string, string> }>;
}
```

Observed types:

| source | type | meaning | UI surface? |
|---|---|---|---|
| `USER_EXPLICIT` | `USER_INPUT` | The prompt we sent (or a `USER_SETTINGS_CHANGE` annotation mid-stream) | no — already echoed by route layer |
| `SYSTEM` | `CONVERSATION_HISTORY` | Internal context snapshot | no |
| `MODEL` | `PLANNER_RESPONSE` with `tool_calls` | Tool dispatch (1 call per step in practice; multi-call is shape-supported) | **yes — tool card** |
| `MODEL` | `PLANNER_RESPONSE` with `content` (no `tool_calls`) | Visible assistant text (interleaved or final) | **yes — text bubble** |
| `MODEL` | `PLANNER_RESPONSE` with `thinking` field (may also have content OR tool_calls) | Sporadic thought-summary text — model decides per step | **yes — thinking block** |
| `MODEL` | `LIST_DIRECTORY` | Tool result for `list_dir` | **yes — tool card body** |
| `MODEL` | `VIEW_FILE` | Tool result for `view_file` | **yes — tool card body** |
| `MODEL` | `RUN_COMMAND` | Tool result for `run_command` | **yes — tool card body** |
| `MODEL` | `GREP_SEARCH` | Tool result for `grep_search` | **yes — tool card body** |
| `MODEL` | `MCP_TOOL` | Tool result for `call_mcp_tool` | **yes — tool card body** |
| `MODEL` | `GENERIC` | Tool result for `list_permissions` and other generic tools | **yes — tool card body** |
| `MODEL` | (unknown future types) | Likely a future tool result | **yes — tool card body, by default** |

### Important shape facts (from live probe)

- **Tool result correlation is positional** — agy does NOT include a
  call-id on either the dispatch or the result. The result line for
  step N is the line at step N+1 (or the next non-PLANNER_RESPONSE
  MODEL line). We synthesise a stable `toolCallId =
  agy-tc-${step_index}-${i}` for each dispatched call and match the
  next result line to the oldest pending dispatch in a FIFO queue.
- **`tool_calls[].args` values are pre-JSON-stringified** (each value
  is a JSON-encoded string, e.g. `"\"vibe_kanban\""`). We feed the
  whole object through `JSON.stringify` for the `input_json_delta`
  payload; the UI then displays the double-encoded values, which is
  legible enough for the PoC.
- **`thinking` is sporadic** — across 4 live turns it appeared on
  0–32 % of `PLANNER_RESPONSE` steps. The mapping must keep working
  when `thinking` is absent for a whole turn (zero-thinking
  regression, transcript `643def8a-…`).
- **Step ordering** within one step: thinking precedes the model's
  tool-call / content decision. We emit thinking deltas **before** the
  tool/content events for the same step.
- **Per-step atomicity** — agy never emits an `IN_PROGRESS` partial,
  only a single `DONE` line per step. Streaming is at step
  granularity, not token granularity (NOTE(vib-193-followup-1)).
- **Tool result `content` can be large** — `RUN_COMMAND` on a verbose
  command produces multi-KB of output; an `MCP_TOOL` result may be
  saved to a side-file and only a pointer ends up in `content`. We
  cap synthesised `tool_result.content` at `MAX_TOOL_RESULT_CHARS`
  (~256 KiB) with a `[…truncated]` suffix to stay well inside the
  parser's 16 MiB line cap. The UI tool card already supports
  collapse/expand for long bodies (VIB-138 / VIB-184).

## Mapping decisions

For each transcript line `L` with `source == "MODEL"` and
`status == "DONE"`:

1. **Lazy-open the host message.** On the first MODEL line of the
   turn, emit `stream_event { message_start { id: hostId } }` and
   set `state.messageStarted = true`. All subsequent content blocks
   reference the same host id (TD §3.3 + §6.3).

2. **`PLANNER_RESPONSE`** — synthesise zero or more content blocks per
   step, in this order:

   - If `thinking` present and non-empty:
     - `content_block_start { thinking, index: N }`
     - `content_block_delta { thinking_delta, thinking, index: N }`
       (one delta per `MAX_DELTA_CHARS` slice)
     - `content_block_stop { index: N }`
   - If `tool_calls[]` non-empty: for each `tool_calls[i]`:
     - `toolCallId = "agy-tc-${step_index}-${i}"`
     - `content_block_start { tool_use, id: toolCallId, name: tool_calls[i].name, index: M }`
     - `content_block_delta { input_json_delta, partial_json: JSON.stringify(tool_calls[i].args), index: M }`
     - `content_block_stop { index: M }`
     - Push `toolCallId` onto the per-turn FIFO `pendingResults` queue.
   - If `content` present, non-empty, **and** `tool_calls[]` is empty:
     - `content_block_start { text, index: P }`
     - `content_block_delta { text_delta, text, index: P }`
       (one delta per `MAX_DELTA_CHARS` slice)
     - `content_block_stop { index: P }`

   We deliberately close every block immediately rather than keeping a
   "current open text block" across steps. agy's per-step atomicity
   makes the close cheap and the Emitter happily collapses multiple
   text blocks under one host id into one continuous text bubble (per
   `agui.ts:handleStreamEvent` reducer rules).

3. **Tool result types** (`LIST_DIRECTORY`, `VIEW_FILE`, `RUN_COMMAND`,
   `GREP_SEARCH`, `MCP_TOOL`, `GENERIC`, plus any unknown MODEL type
   that carries `content` and is not `PLANNER_RESPONSE`):
   - Pop the oldest pending `toolCallId` off the FIFO.
   - Synthesise a `user`-typed line:
     ```json
     { "type":"user", "message": { "content":[
         { "type":"tool_result", "tool_use_id":"<toolCallId>", "content":"<truncated content>" }
     ] } }
     ```
   - If the FIFO is empty (defensive: shouldn't happen with current
     agy), skip the line silently — the Emitter would otherwise emit
     a `ToolCallResult` with an unknown id.

4. **Terminal close.** When the source's tail loop exits (process exit
   + drained file), the existing transcript-tail terminal logic plus
   `synthesiseStream` emit `message_stop` and the appropriate
   `result/success | error` line. No change required here.

5. **Schema mismatch.** If a line is malformed JSON, lacks
   `type`/`source`, or otherwise looks structurally wrong, the parser
   falls back through the existing `agyState.incompatibleSchema`
   short-circuit (graceful degradation — the host's plain-text synth
   fallback path takes over). VIB-193's behaviour preserved.

## Structural equivalence checklist (UI-level)

After the rewrite, an agy turn through HoliChat should produce:

- [x] One tool card per `tool_calls[]` entry, default-collapsed,
      expandable on click, exactly like Claude's `tool_use` blocks
      (VIB-138 / VIB-184 tool-card aggregation works because we
      emit the same `ToolCallStart` / `ToolCallArgs` / `ToolCallEnd` /
      `ToolCallResult` event sequence).
- [x] Per-step "thinking" surface (when present) via the same
      `Custom { name: "thinking" }` events Claude uses.
- [x] Intermediate text rendered as it lands (each non-tool
      `PLANNER_RESPONSE` with `content` produces a text bubble).
- [x] Zero-thinking turn (`643def8a-…` regression): UI shows tool-call
      progression as soon as the first dispatch lands — NOT a blank
      spinner. The first `content_block_start { tool_use }` opens the
      host message immediately.
- [x] Rich-thinking turn (`f592e6e3-…` regression): all 37 tool calls
      + 12 thinking blocks visible, interleaved as agy emitted them.
- [x] Final assistant text bubble at end-of-turn.
- [x] Claude executor path unchanged — the rewrite only touches
      `agy-transcript.ts` + tests; the Claude default path doesn't
      route through agy's parseLine.

## Out of scope (followups)

Same followups as VIB-193 still apply; specifically:

- `vib-193-followup-1` — true per-token streaming (still step-level
  granularity here; agy hasn't exposed a token stream).
- `vib-193-followup-3` — multi-process claimed-dir safety.
- `vib-193-followup-4` — `--continue`/`--conversation` resume mapping.
- `vib-193-followup-7` — multi-source merge / reorder buffer.

VIB-194 implements `vib-193-followup-5` (tool-call surfacing). The
old NOTE comment is removed from `agy-transcript.ts`.
