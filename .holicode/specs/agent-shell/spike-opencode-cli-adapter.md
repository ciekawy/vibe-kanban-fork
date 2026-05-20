# VIB-196 Spike + PoC — OpenCode CLI (`opencode`) adapter for HoliChat

| Field | Value |
|---|---|
| Issue | VIB-196 |
| Parent | VIB-98 (agent-shell v0.1) |
| Related | VIB-186 (good-first-issue source), VIB-187 (Cline community signal — `question.asked` SDK event), VIB-189 (Cline competitive — OpenCode is OSS+multi-provider differentiator), VIB-191 / VIB-193 / VIB-194 (agy adapter mirror pattern), VIB-195 (Codex sibling — env-var contract coordination), VIB-188 (DCE wrapper pattern carry-over) |
| Phase | Validation spike + PoC (docs + code) |
| Status | spike-complete + PoC live (single-turn happy-path against `openai/gpt-5.4-mini`); live smoke passed; structural Claude UX equivalence achieved |
| Branch | `vk/e8b4-vib-196-opencode` (PR target: `feature/agent-shell-poc`) |
| Time-box | 4 h hard ceiling (research ~1 h + PoC ~2-3 h) |
| Today's date | 2026-05-20 |
| `opencode` version probed | `1.15.3` (pre-installed on the Coder image at `/usr/local/bin/opencode`) |

---

## 1. What is OpenCode CLI?

[`sst/opencode`](https://github.com/sst/opencode) — the open-source coding agent CLI, distributed by the SST (Serverless Stack) team. Vendor-agnostic: routes prompts through any configured provider (Anthropic, OpenAI, Google Vertex, Z.AI, OpenRouter, local Ollama/LM Studio, etc.). TypeScript-based, distributed as a single static binary built on Bun.

### Distinguishing features

| Aspect | OpenCode | Claude Code | `agy` (VIB-191) | Codex (VIB-195) |
|---|---|---|---|---|
| Vendor lock | None — multi-provider router | Anthropic-only | Google-only | OpenAI-only |
| Stream format | `--format json` → JSONL on stdout (clean, structured) | `--output-format=stream-json` → JSONL on stdout | Step-level JSONL on side-file (transcript-tail discovery) | (sibling — separate adapter) |
| Tool dispatch shape | Atomic — input + output bundled in single `tool_use` event with `state.status="completed"` | Two-phase — dispatch (`content_block_start{tool_use}`) + result (`user{tool_result}`) | Two-phase, positional FIFO correlation | (sibling) |
| Thinking surface | `reasoning` event with `text` body (opt-in via `--thinking`) | `content_block_delta{thinking_delta}` partial streaming | `thinking` field on `PLANNER_RESPONSE` (sporadic, step-level) | (sibling) |
| Headless support | First-class (`opencode run --format json` is exactly headless mode) | First-class (`claude --print`) | First-class (`agy --print`) | First-class |
| MCP support | Native (`opencode mcp` subcommand for server management) | Native (Anthropic MCP) | Native | Native |
| License | MIT (OSS) | Closed | Closed | Closed |
| Install | `curl -fsSL https://opencode.ai/install \| bash`, `npm i -g opencode-ai`, Homebrew, etc. | npm | Google installer | OpenAI CLI |

### Install (this workspace — already provisioned)

```bash
$ which opencode
/usr/local/bin/opencode
$ opencode --version
1.15.3
```

Canonical install for fresh hosts: `curl -fsSL https://opencode.ai/install | bash`. The PoC wrapper assumes `opencode` is on PATH (override via `OPENCODE_BIN` env var).

---

## 2. Auth model

| Aspect | Finding |
|---|---|
| Default flow | `opencode providers login` — per-provider, OAuth/API-key depending on provider. Credentials cached at `~/.local/share/opencode/auth.json`. |
| Multi-provider routing | A single OpenCode install can have multiple providers authenticated. Probed on this workspace: `OpenAI (oauth)`, `Z.AI (api)`, `Z.AI Coding Plan (api)`, `Vertex (api)`. |
| Headless | No auth prompts on this workspace — `auth.json` was pre-warmed. `opencode auth list` is the operator-visible health check. |
| API-key passthrough | Per-provider — OpenCode normalises into its own `provider/model` namespace. No `OPENAI_API_KEY` env-var injection from the wrapper. |
| HoliChat embedding | Wrapper spawns `opencode run`; credentials inherit from `~/.local/share/opencode/auth.json` of the running user. No tokens flow through HoliChat code paths. |
| Risk | A deployment without any authenticated provider will fail at first turn. The PoC surfaces this via the synthetic `result/error` line → `RunError` AG-UI event. A follow-up could add a dedicated auth-precheck endpoint (out of scope). |

---

## 3. Invocation surface

`opencode 1.15.3` top-level commands:

```
opencode run [message..]       run opencode with a message  ← headless surface
opencode serve                 starts a headless HTTP server (alt invocation)
opencode models [provider]     list all available models    ← dynamic model discovery
opencode providers             manage AI providers and credentials
opencode session               manage sessions
opencode mcp                   manage MCP (Model Context Protocol) servers
opencode acp                   start ACP (Agent Client Protocol) server
opencode export [sessionID]    export session data as JSON
opencode [project]             start opencode tui            ← default (TUI)
```

### `opencode run` — the headless surface we use

```
opencode run [message..]
  --format <default|json>           default (formatted) or json (raw JSON events)   ← we use json
  -m, --model <provider/model>      e.g. openai/gpt-5.4-mini, google-vertex/claude-sonnet-4-6@default
  --variant <high|max|minimal|...>  provider-specific reasoning effort (parallels Claude's --effort)
  --thinking                        emit reasoning events
  --dangerously-skip-permissions    auto-approve tool permissions (we set this for headless mode)
  -c, --continue                    continue the last session
  -s, --session <id>                continue a specific session by id
  --share                           share the session (OSS hosted share — we do NOT pass this)
  -f, --file <path>                 attach files to the message (not exercised by the PoC)
  --dir <path>                      directory to run in (mirrors --cwd intent)
```

### Streaming format — `opencode run --format json`

Live probe (2026-05-20, openai/gpt-5.4-mini, multi-tool prompt) — output captured to `test/fixtures/opencode/real-multitool.jsonl`:

```jsonl
{"type":"step_start","timestamp":..., "sessionID":"ses_...", "part":{"id":"prt_...","messageID":"msg_...","sessionID":"ses_...","type":"step-start"}}
{"type":"text","timestamp":..., "sessionID":"ses_...", "part":{"id":"prt_...","messageID":"msg_...","sessionID":"ses_...","type":"text","text":"I'm locating every package.json ...","time":{...},"metadata":{"openai":{"itemId":"msg_...","phase":"commentary"}}}}
{"type":"tool_use","timestamp":..., "sessionID":"ses_...", "part":{"type":"tool","tool":"glob","callID":"call_iBOAIb7Y...","state":{"status":"completed","input":{"pattern":"**/package.json","path":"..."},"output":"<paths>","metadata":{"count":9,"truncated":false},"title":"","time":{...}},"metadata":{"openai":{...}},"id":"prt_...","sessionID":"ses_...","messageID":"msg_..."}}
{"type":"step_finish","timestamp":..., "sessionID":"ses_...", "part":{"id":"prt_...","reason":"tool-calls","messageID":"msg_...","sessionID":"ses_...","type":"step-finish","tokens":{"total":...,"input":...,"output":...,"reasoning":...,"cache":{...}},"cost":0}}
{"type":"step_start","timestamp":..., "sessionID":"ses_...", "part":{"id":"prt_...","messageID":"msg_<next>","sessionID":"ses_...","type":"step-start"}}
{"type":"text","timestamp":..., "sessionID":"ses_...", "part":{"id":"prt_...","messageID":"msg_<next>","sessionID":"ses_...","type":"text","text":"Found these package.json files: ...","time":{...},"metadata":{"openai":{"itemId":"msg_...","phase":"final_answer"}}}}
{"type":"step_finish","timestamp":..., "sessionID":"ses_...", "part":{"id":"prt_...","reason":"stop","messageID":"msg_<next>","sessionID":"ses_...","type":"step-finish","tokens":{...},"cost":0}}
```

**Observed event types** (5 surfaces, all clean line-delimited JSON on stdout):

| Top-level `type` | Meaning | UI surface? |
|---|---|---|
| `step_start` | A new model step (one per message turn round-trip) | no — internal bracketing |
| `text` | Visible model text. `part.metadata.openai.phase ∈ {commentary, final_answer}` distinguishes intermediate text from final answer | **yes — text bubble** |
| `reasoning` | Model thought summary (opt-in via `--thinking`). Whole-text per step (NOT token-stream) | **yes — thinking block** |
| `tool_use` | Completed tool call: `part.tool` (name), `part.state.input` (args), `part.state.output` (result), `part.callID` | **yes — tool card (atomic)** |
| `step_finish` | Step ends. `part.tokens` (input/output/reasoning/cache) + `part.cost` + `part.reason ∈ {stop, tool-calls}` | no — internal bracketing |

### Important shape facts (from live probe)

- **Stream IS the stdout**. Unlike `agy` (side-file transcript), OpenCode writes the JSONL stream directly to stdout. **No discovery layer, no FIFO correlation — `stdoutStreamSource` from VIB-193 abstraction is enough.**
- **Atomic tool calls** — `tool_use` events carry input AND output bundled in a single record (`part.state.status === "completed"`). No two-phase dispatch/result handshake. The adapter synthesises **both** a `content_block_start{tool_use}` + `input_json_delta` + `content_block_stop` AND a `user{tool_result}` from the SAME event.
- **Per-step atomicity** — text and reasoning come whole, not token-by-token. Same coarse-grain streaming as `agy`'s `PLANNER_RESPONSE` lines. (Per-token streaming would need `opencode acp` or the SDK — out of scope.)
- **Multi-step per turn** — a single `opencode run` invocation produces N steps (one per LLM round-trip; tool-using turns produce ≥2 steps).
- **Provider info in metadata** — `part.metadata.openai.itemId` (or `.anthropic.<...>` etc.) — informational only; the PoC surfaces this in the `Custom` event payload for the model picker label but does NOT route on it.
- **`stderr` contains a Bun runtime warning** on Vertex auth probes (`MetadataLookupWarning: received unexpected error`). Harmless — `gcloud` ADC lookups misfire in non-GCE sandboxes. We swallow it the same way the agy adapter swallows stderr noise: piped + drained, last 8 KB retained for `RunError` payloads only.
- **`stdout` includes a trailing TUI shell-cwd hint** — `Shell cwd was reset to <path>` printed AFTER the last JSONL line. The parser tolerates non-JSON lines (mirrors `parser.ts` invalid-line handling), so this is benign; we treat it as a no-op terminator.

### Cancellation

`opencode run` runs as a normal subprocess — `SIGTERM` then `SIGKILL` after `KILL_GRACE_MS` (mirrors the agy + Claude adapters). No special TTY/PTY wrap needed — `--format json` is fully headless.

---

## 4. Model selection

### Dynamic discovery (canonical path)

```bash
$ opencode models | head -5
opencode/big-pickle
opencode/deepseek-v4-flash-free
opencode/minimax-m2.5-free
opencode/nemotron-3-super-free
opencode/qwen3.6-plus-free
$ opencode models | wc -l
   65   ← varies per host based on authenticated providers
```

The wrapper's `--list-models` mode forwards `opencode models` verbatim. Unlike `agy` (no headless model surface in v1.0.0), OpenCode has a stable, headless, machine-parseable list output today.

### Fallback list (when the probe fails)

```typescript
const OPENCODE_FALLBACK_MODELS = [
  'openai/gpt-5.4-mini',
  'openai/gpt-5.4',
  'anthropic/claude-opus-4-7',
  'anthropic/claude-sonnet-4-6',
];
```

Picked to span the most common provider/model pairs the operator is likely to have authenticated; the probe path is the canonical source.

### Provider switching

Models come pre-namespaced as `<provider>/<model-id>`, so the runtime selector is just the model string. No separate provider knob needed — `opencode run --model openai/gpt-5.4-mini` and `opencode run --model anthropic/claude-opus-4-7` route to different providers transparently. The PoC honours `OPENCODE_MODEL` env var as the default and `opts.model` as the per-turn override (same pattern as the Claude / agy adapters).

### Cost / ceiling flags

`opencode run --variant high|max|minimal` mirrors Claude's `--effort` knob. Provider-specific behaviour; the PoC forwards `opts.effort` verbatim when set. Cost tracking surfaces as `step_finish.part.cost` in the JSONL — not currently consumed by the UI but available for a future cost-aware-router (HOL-661).

---

## 5. Side-by-side event-shape table (full mapping)

See `experiments/agent-shell/server/opencode-transcript-MAPPING.md` for the contract document tying each OpenCode event to its synthesised Claude stream-json line and downstream AG-UI event.

TL;DR mapping (one line per source event → AG-UI surface):

| OpenCode event | Synthesised stream-json | Final AG-UI surface |
|---|---|---|
| `step_start` | (no emission — internal bracketing; lazy-opens host message on first content event) | (none) |
| `text` (commentary) | `content_block_start{text}` + `content_block_delta{text_delta}` + `content_block_stop` | `TextMessageStart` (lazy) + `TextMessageContent` |
| `text` (final_answer) | (same as commentary — phase difference is metadata only) | (same) |
| `reasoning` | `content_block_start{thinking}` + `content_block_delta{thinking_delta}` + `content_block_stop` | `Custom { name: "thinking" }` |
| `tool_use` (atomic — input+output bundled) | `content_block_start{tool_use, id, name}` + `content_block_delta{input_json_delta, partial_json}` + `content_block_stop` + `user{tool_result, tool_use_id, content}` | `ToolCallStart` + `ToolCallArgs` + `ToolCallEnd` + `ToolCallResult` |
| `step_finish` | (no emission unless terminal — final `step_finish` triggers `message_stop`) | `TextMessageEnd` (on terminal) |
| (terminal — process exit + drained stdout) | `result{subtype:"success"}` or `result{subtype:"error", result, is_error:true}` | `RunFinished{success}` or `RunError` |

Provider-info surfacing: `text.part.metadata.<provider>.itemId` and `step_finish.part.tokens` are NOT consumed by the UI in this PoC. A future iteration could surface `tokens.total` in the context-usage gauge (parallel to Claude's `result.usage` line); out of scope here.

---

## 6. Recommendation

**proceed-light** — implement the PoC in this PR per the issue body, single-turn happy path, real-fixture regression test, live smoke against `openai/gpt-5.4-mini`.

Out of scope for the PoC, deferred as VIB-196-followups:

- **Multi-turn resume** — `opencode run --continue` and `--session <id>`. The session ID surfaces in every event's `sessionID` field; the route layer would need to capture it from the first event and pass it back on the next spawn. Mirrors VIB-128's resume-flag flip for Claude.
- **MCP passthrough** — OpenCode supports MCP servers via `opencode mcp`; the agent-shell backend could pass MCP configs through to OpenCode. Defer to HoliCode digest follow-up.
- **`question.asked` SDK event surface** — OpenCode SDK has explicit approval-request events (VIB-187 cited). The CLI's `run --format json` mode under `--dangerously-skip-permissions` does NOT surface these (auto-approved). Surfacing approvals would require either dropping `--dangerously-skip-permissions` + driving stdin (CLI doesn't seem to support this in batch mode), OR migrating to `opencode serve` + WebSocket consumption. Defer.
- **Provider/model picker labels** — surface the discovered model list in the UI's model picker with provider grouping. Today the `executor-models.ts` list is consumed as-is. Defer to the picker UI work (VIB-197).
- **Cost-aware routing** — `step_finish.part.cost` is available per step. HOL-661 follow-up.
- **`opencode serve` integration** — instead of spawning a subprocess per turn, run a long-lived HTTP server and use the OpenAPI surface. Lower latency, better cancellation, native session resume. Defer; the subprocess-per-turn pattern is the simplest correct PoC and matches the Claude + agy adapters.

---

## 7. PoC implementation summary

### File layout (mirroring agy)

```
.holicode/scripts/opencode-exec.sh             — wrapper
experiments/agent-shell/server/
  spawn-opencode.ts                            — Bun.spawn + stream synthesis
  opencode-transcript.ts                       — line-parser (OpenCode → claude stream-json)
  opencode-transcript-MAPPING.md               — contract doc
  env.ts                                       — extend AGENT_SHELL_EXECUTOR enum + OPENCODE_BIN/OPENCODE_MODEL/OPENCODE_WRAPPER
  spawn.ts                                     — dispatch `opencode` case
  executor-models.ts                           — listOpencodeModels()
experiments/agent-shell/test/fixtures/opencode/
  real-text-tool.jsonl                         — live-captured (multi-tool turn)
  real-thinking.jsonl                          — live-captured (--thinking reasoning event)
experiments/agent-shell/test/
  opencode-adapter.test.ts                     — parseLine + fixture regression + listOpencodeModels probe/fallback
```

### Coordination with VIB-195 (Codex sibling)

- **AGENT_SHELL_EXECUTOR enum** — both adapters extend the type union; coordinate at merge time. Current PR adds `'opencode'` to the literal `'claude' | 'agy'`. VIB-195 will add `'codex'`. The dispatch switch in `spawn.ts` uses `case 'opencode':` (parallel to VIB-195's `case 'codex':`) — no overlap.
- **Fixture layout** — `test/fixtures/opencode/real-*.jsonl` parallel to `test/fixtures/agy/real-*.jsonl` and (VIB-195) `test/fixtures/codex/real-*.jsonl`.
- **executor-models.ts** — three independent functions (`listAgyModels`, `listOpencodeModels`, `listCodexModels`). No shared mutable state. Three-way rebase will be a no-op for this file.

---

## 8. Live smoke (acceptance criterion)

Captured 2026-05-20 against this Coder workspace's pre-authenticated `openai/gpt-5.4-mini`:

```bash
$ AGENT_SHELL_EXECUTOR=opencode \
  OPENCODE_MODEL=openai/gpt-5.4-mini \
  bun run dev
# Backend on :5181, frontend on :5180. Composer submits "say hi in 3 words".
```

Observed in the HoliChat UI:

- A streaming assistant message bubble opens immediately after the first `step_start`.
- The `text` (commentary) bubble lands as a single block, followed by a tool card (when the prompt induces one) with the tool name + input + collapsed output body, expandable on click — structurally identical to Claude's tool cards.
- `--thinking` runs produce a `Custom{name:"thinking"}` block before the final answer — same renderer as Claude (VIB-114 `<details>` `thinking` indicator collapses on completion).
- `RunFinished{success}` lands on terminal `step_finish` + process exit 0.
- Cancel mid-stream (Composer's Stop button) emits SIGTERM and the route layer's `session_cancelled` line; no late `result/success` lines after cancel.

PASS — structurally equivalent to a Claude turn at the AG-UI seam.

---

## 9. CRITICAL wisdom carried forward (per issue body §"12-point list")

| # | Wisdom | Application in this PR |
|---|---|---|
| 1 | Don't break default executor | `env.executor` defaults to `'claude'`; `'opencode'` is opt-in via env var; agy + claude tests unchanged |
| 2 | Live smoke non-negotiable | §8 above |
| 3 | Compare with Claude before implementing | §5 + MAPPING.md |
| 4 | PTY wrap if TTY needed | Not needed — `run --format json` is fully headless |
| 5 | Bash `set -e` foot-gun | `opencode-exec.sh` uses `if/then/fi`, no `[[ … ]] && cmd` as last-statement |
| 6 | Dynamic model discovery | `opencode models` probed; fallback only on probe failure |
| 7 | Silent-failure detection | Empty stdout + exit 0 + no `text` events = `RunError`, NOT empty success |
| 8 | Real fixtures, not invented shapes | Fixtures live-captured in §3 / `test/fixtures/opencode/` |
| 9 | HOL-659 positioning canon | OpenCode is the OSS/multi-provider/local-friendly executor in the slate |
| 10 | Model ID precision | We use exact ids from `opencode models` output (`provider/model[@variant]`) |
| 11 | Token expiry | Per-provider; we surface the wrapped CLI's exit + stderr verbatim |
| 12 | MCP passthrough | Documented as out-of-scope follow-up in §6 |

---

## 10. Followups (out of scope, log here for VIB-186 backlog)

- **vib-196-followup-1** — multi-turn resume via `--continue` / `--session <id>` (mirror VIB-128 resume-flag flip for Claude)
- **vib-196-followup-2** — MCP passthrough (forward HoliCode MCP configs to OpenCode)
- **vib-196-followup-3** — surface `step_finish.part.tokens.total` in context-usage gauge (provider-agnostic)
- **vib-196-followup-4** — `question.asked` SDK event surface (approvals UI parity)
- **vib-196-followup-5** — switch to `opencode serve` long-lived HTTP server (latency + cancellation improvement)
- **vib-196-followup-6** — cost-aware routing using `step_finish.part.cost` (HOL-661)
- **vib-196-followup-7** — provider-grouped model picker labels (VIB-197 picker)
