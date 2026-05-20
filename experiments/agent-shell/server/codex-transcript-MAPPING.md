# `codex` event stream → AG-UI event mapping

VIB-195 — translate OpenAI Codex CLI's `exec --json` event stream into
a UI turn that is **structurally equivalent to a Claude turn** (tool
cards, intermediate text, thinking-when-present).

This document captures the side-by-side comparison of the event shapes
and the mapping decisions we make. It is the contract for
`codex-transcript.ts` and the regression fixtures in
`test/fixtures/codex/`.

## TL;DR

`codex-transcript.ts` does **not** emit AG-UI events directly. It
synthesises Claude-shaped JSONL (`stream_event` + `user` line types),
feeds those into the existing `parser.parseLine` → `Emitter` pipeline,
and the Emitter produces AG-UI events identically to a real Claude
turn. The seam is one layer below the executor adapter so tool-card
aggregation, context-usage handling, and reducer rules all stay shared.

## Source-of-truth references

- Claude → AG-UI mapping: `experiments/agent-shell/server/agui.ts`
  (`Emitter.handleStreamEvent` + `handleUserLine`).
- agy → AG-UI mapping (sibling executor):
  `experiments/agent-shell/server/agy-transcript-MAPPING.md`.
- Codex event-stream shape: live probes on 2026-05-20 against codex
  0.130.0 with `--json --sandbox read-only --skip-git-repo-check
  --dangerously-bypass-approvals-and-sandbox`:
  - `real-simple-greeting.jsonl` — 4 lines, one agent_message
  - `real-rich-tool-use.jsonl` — 14 lines, 3 command_execution + 1
    file_change + 3 agent_message
  - `real-math-reasoning.jsonl` — 4 lines, one agent_message with
    `reasoning_output_tokens: 64` (reasoning text NOT exposed via
    `exec --json` — see §"Out of scope" below)
- All three are verbatim at `experiments/agent-shell/test/fixtures/codex/`.

## Claude streaming event vocabulary (target)

See `agy-transcript-MAPPING.md` §"Claude streaming event vocabulary
(target)" — the same Anthropic Responses-API echo table applies. The
short version: `stream_event` content_block / delta / stop lines for
tool dispatch + tool args + thinking + text; `user` lines for tool
results; `result` lines for terminal success/error.

## Codex event vocabulary (source)

Per the live probes, codex `exec --json` writes one JSONL line per
*event* on stdout:

```ts
interface CodexEnvelope {
  type:
    | "thread.started"      // first event of a thread
    | "turn.started"        // start of one assistant turn
    | "item.started"        // long-running item dispatch (tool calls)
    | "item.completed"      // any item — agent_message, tool result
    | "turn.completed";     // terminal — carries usage stats
  thread_id?: string;
  item?: CodexItem;
  usage?: { input_tokens, cached_input_tokens, output_tokens,
            reasoning_output_tokens };
}

interface CodexItem {
  id: string;               // stable item id, e.g. "item_0"
  type: "agent_message"     // visible assistant text
      | "command_execution" // shell tool call
      | "file_change"       // edit / add / delete files
      | string;             // open-ended for forward compat
  status?: "in_progress" | "completed" | "failed";

  // agent_message
  text?: string;

  // command_execution
  command?: string;
  aggregated_output?: string;
  exit_code?: number | null;

  // file_change
  changes?: Array<{ path: string; kind: "add" | "modify" | "delete" }>;
}
```

Observed event flow on a representative turn (rich-tool-use fixture):

| # | Line type | Item type | UI surface |
|---|---|---|---|
| 1 | `thread.started` | — | filtered |
| 2 | `turn.started` | — | filtered |
| 3 | `item.completed` | `agent_message` | text bubble |
| 4 | `item.started` | `command_execution` | tool card opens |
| 5 | `item.completed` | `command_execution` | tool card body + close |
| 6 | `item.started` | `command_execution` | tool card opens |
| 7 | `item.completed` | `command_execution` | tool card body + close |
| ... | ... | ... | ... |
| N | `item.completed` | `agent_message` | text bubble |
| N+1 | `turn.completed` | — | terminal close + `result/success` |

### Important shape facts (from live probe)

- **Explicit dispatch↔result correlation by `item.id`** — codex tags
  every item with a stable `id` like `item_0`, `item_1`. We use this
  directly as the synthesised `tool_use.id` and `tool_result.tool_use_id`.
  No positional matching needed (cleaner than agy's FIFO).
- **`agent_message` items only ever arrive as `item.completed`** — they
  are atomic. We do NOT see an `item.started` for them. (Token-level
  streaming is not exposed; the full `text` lands in one event.)
- **`command_execution` items arrive as a pair** — `item.started` first
  with `command` + `status:"in_progress"`, then `item.completed` with
  the same `id` + `aggregated_output` + `exit_code` + `status:
  "completed"|"failed"`.
- **`file_change` items also arrive as a pair**, with `changes:[...]`
  on both events. The `status` flips from `in_progress` to `completed`.
- **No reasoning surface** — `exec --json` does NOT emit reasoning
  text as JSONL events even with `show_raw_agent_reasoning=true`. Only
  the token count lands on `turn.completed.usage.reasoning_output_tokens`.
  See "Out of scope" below — flagged as
  vib-195-followup-thinking.
- **`turn.completed` is the natural terminal** but the host adapter
  decides whether to emit `result/success` vs `result/error` based on
  the process exit code, not the presence of `turn.completed` (a
  crashed codex won't emit it).

## Mapping decisions

For each codex JSONL event line:

1. **`thread.started` / `turn.started`** — filter (no UI surface). The
   host message is opened lazily on the first content event, matching
   the Claude executor's policy.

2. **`item.completed` with `type == "agent_message"`**:
   - Lazy-open host message if not yet started.
   - `content_block_start { text, index: N }`
   - `content_block_delta { text_delta, text, index: N }` (one delta
     per `MAX_DELTA_CHARS` slice)
   - `content_block_stop { index: N }`

3. **`item.started` with `type == "command_execution"`**:
   - Lazy-open host message.
   - `content_block_start { tool_use, id: item.id, name: "shell", index: M }`
   - `content_block_delta { input_json_delta, partial_json: JSON.stringify({command}), index: M }`
   - `content_block_stop { index: M }`
   - Mark `item.id` as dispatched in the per-turn `dispatchedTools` set.

4. **`item.completed` with `type == "command_execution"`**:
   - Defensive: if `item.id` is NOT in `dispatchedTools` (i.e. we
     missed `item.started`), synthesise the dispatch first.
   - Synthesise `user{ content: [ {tool_result, tool_use_id: item.id,
     content: <formatCommandResult(aggregated_output, exit_code,
     status)>} ] }`.
   - `formatCommandResult` returns `aggregated_output` verbatim on
     `exit_code === 0` and `status === "completed"`; otherwise
     prefixes a `[exit code: N; status: ...]\n` marker so the UI
     tool card signals failure.

5. **`item.started` with `type == "file_change"`**: same as command,
   with `name: "apply_patch"` and `args: { changes }`.

6. **`item.completed` with `type == "file_change"`**: same as command,
   but the tool_result.content is a JSON-stringified
   `{ status, changes }` envelope.

7. **`item.started` / `item.completed` with unknown `type`** —
   default-on for forward compatibility. Treat as a generic tool with
   `name = item.type`. The result body is `aggregated_output`,
   `output`, or a JSON-stringified envelope (whichever is available).
   This matches the agy parser's policy for unknown MODEL types
   (`CODE_ACTION`, etc.).

8. **`turn.completed`** — filter. The host adapter
   (`synthesiseStream` in `spawn-codex.ts`) emits `message_stop` +
   `result/success | result/error` based on the process exit code.

9. **Schema mismatch** — if a line is malformed JSON, lacks `type`, or
   otherwise looks structurally wrong, the parser flips
   `incompatibleSchema` and stops emitting. The adapter's terminal
   close still runs (graceful degradation — same shape as the agy
   parser).

## Structural equivalence checklist (UI-level)

After the parser lands, a codex turn through HoliChat should produce:

- [x] One tool card per `command_execution` item, opened on
      `item.started` and closed with the aggregated output on
      `item.completed`. Tool-card aggregation (VIB-138 / VIB-184)
      works because the synthesised event sequence is identical to
      Claude's `ToolCallStart` / `ToolCallArgs` / `ToolCallEnd` /
      `ToolCallResult` chain.
- [x] One tool card per `file_change` item, named `apply_patch`,
      with the `changes` array as args and `{status, changes}` as
      the result body.
- [x] Intermediate text rendered as it lands — each `agent_message`
      item produces a text bubble. Multiple agent_messages in one
      turn (rich-tool-use fixture has three) interleave with tool
      cards in event order.
- [x] Empty-turn / silent-failure protection — on `exit_code === 0`
      with no events, the adapter emits an empty text block + close
      so the Emitter reaches a consistent final state. On non-zero
      exit, it surfaces stderr tail as `RunError`.
- [x] Claude + agy executor paths UNCHANGED — the dispatch in
      `spawn.ts` routes `executor === "codex"` only; other branches
      keep their existing behaviour.
- [ ] **Thinking surface** — degraded. Codex does NOT expose
      reasoning text via `exec --json` (only the token count). The
      UI's `Custom { name: "thinking" }` event surface stays
      operational for the Claude + agy executors; for codex it
      simply isn't emitted. Recipe doc + spike both flag this as a
      followup (vib-195-followup-thinking).

## Live smoke recipe

For an end-to-end smoke against the real codex CLI on a Coder
workspace where `codex login` has been run once:

```bash
# 1. Ensure codex is authenticated
codex login status  # expect: "Logged in using ChatGPT"

# 2. From the agent-shell experiment dir, with codex executor selected:
cd experiments/agent-shell
AGENT_SHELL_EXECUTOR=codex bun run dev

# 3. In another shell, send a turn via the HTTP API
curl -s -X POST http://localhost:5181/api/sessions \
  -H 'content-type: application/json' \
  -d '{"cwd":"/tmp"}' | jq .

# 4. Open HoliChat in a browser → http://localhost:5180
#    Type: "list files in current dir using a shell command and tell me what's there"
#    Expect: tool card for `shell` opens, body shows ls output, agent_message
#            bubble explains the result. Structurally identical to a Claude turn.
```

If codex auth is lapsed: the turn surfaces a `RunError` from the
stderr tail (e.g. `Error: not logged in. Run \`codex login\`.`).

## Out of scope (followups)

- **`vib-195-followup-thinking`** — Codex does not expose reasoning
  text via `exec --json`. The token count lands on
  `turn.completed.usage.reasoning_output_tokens`. A future codex
  release may add a `reasoning` item type — when it does, this
  parser's "unknown item type" fallback already surfaces it as a
  tool card; a one-line patch turns it into a `thinking_delta`
  event instead.
- **`vib-195-followup-resume`** — multi-turn via `codex exec resume
  <thread_id>` / `--last`. Maps cleanly onto the
  `SpawnOpts.resume` + `opts.sessionId` plumbing we already use for
  Claude; just needs the wrapper to thread the thread_id and the
  adapter to capture it on `thread.started`.
- **`vib-195-followup-mcp`** — MCP server passthrough. Codex
  declares MCP servers in `~/.codex/config.toml`; nothing in the
  adapter needs to change to pass MCP tool calls through (they
  arrive as `command_execution` or unknown items in the JSONL).
  Validation needs a workspace with a configured MCP server.
- **`vib-195-followup-permissions`** — per-turn approval flow. We
  use `--dangerously-bypass-approvals-and-sandbox` for the PoC.
  A future approval-driven flow would need codex's `app-server` /
  `remote-control` mode, not `exec`.
