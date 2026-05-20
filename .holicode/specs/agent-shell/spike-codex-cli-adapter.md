# Spike — OpenAI Codex CLI executor adapter (VIB-195)

**Status**: research complete + PoC landed
**Author**: agent worker (VIB-195)
**Date**: 2026-05-20
**Time-box**: research ≤ 1 h, PoC ≤ 3 h
**Recommendation**: **proceed-full** — Codex CLI's `exec --json` is the
cleanest of the three executors so far (Claude, agy, Codex) and ships
day-one Claude UX equivalence with ~300 LOC of adapter code.

## 1. What is OpenAI Codex CLI?

OpenAI Codex CLI is a Rust binary distributed at
[`openai/codex`](https://github.com/openai/codex). It ships pre-installed
in the Coder cloud workspace template used by this fork.

- **Binary on this host**: `/usr/local/bin/codex` (`codex-cli 0.130.0`)
- **Install path on a fresh Coder workspace**: bundled in the base image
  (no extra step needed). Upstream install (when missing) is via the
  installer at `https://github.com/openai/codex/releases` or
  `npm install -g @openai/codex` (community npm wrapper); the Rust binary
  is the canonical artefact, the npm package is a thin postinstall.
- **License**: Apache 2.0.
- **Config dir**: `~/.codex/` (or `$CODEX_HOME`). Contains:
  - `auth.json` — credentials (ChatGPT OAuth tokens OR
    `OPENAI_API_KEY`)
  - `config.toml` — defaults (model, trust levels, MCP servers)
  - `sessions/` — rolling per-session records (one folder per thread)
  - `models_cache.json` — provider-listed model metadata (cached for
    runtime model discovery; see §4)

## 2. Auth model

Two paths, picked at first run via `codex login`:

| Auth path | Storage | Refresh | Headless-friendly |
|---|---|---|---|
| **ChatGPT OAuth** (default) | `~/.codex/auth.json` token blob | Codex refreshes automatically on `exec` calls; no operator action needed in a workspace where `codex login` has been run once. | Yes — token persists across processes. **Watch for**: token expiry can lapse silently if the workspace has been idle > 30 d; surfaces as a clear stderr message + non-zero exit. |
| **`OPENAI_API_KEY` env** | env var | n/a (long-lived key) | Yes — fully headless, no `codex login` needed. |

Probe on the current workspace: `codex login status` → `Logged in using
ChatGPT`. ✓ — adapter live-smoke uses this path.

**Failure mode**: an expired or missing token returns a stderr banner
(`Error: not logged in. Run \`codex login\`.`) with a non-zero exit.
Our adapter surfaces the stderr tail as `RunError` per the existing
`spawn.ts:STDERR_TAIL_BYTES` pattern — same shape as claude / agy
errors. Silent-failure case (VIB-194 #9): not observed in Codex 0.130.0
— it always exits non-zero on auth lapse.

## 3. Invocation surface

`codex --help` lists eight subcommands. The relevant one is:

```text
codex exec [OPTIONS] [PROMPT]
```

Headless-friendly with `--json` (JSONL on stdout). Other flags we use:

| Flag | Why |
|---|---|
| `--json` | Emit events as JSONL on stdout. Without this, stdout is a TUI-formatted human-readable trace. **Mandatory** for the adapter. |
| `--sandbox <mode>` | `read-only` / `workspace-write` / `danger-full-access`. We pass through from the wrapper. |
| `--dangerously-bypass-approvals-and-sandbox` | Required for headless agent loops with tool calls — otherwise codex blocks on approval prompts. Matches Claude's `--dangerously-skip-permissions`. |
| `--skip-git-repo-check` | Allow running outside a git repo (e.g. ad-hoc `/tmp` cwd). |
| `-m / --model` | Per-turn model override. Defaults to `~/.codex/config.toml`'s `model`. |
| `-C / --cd` | Working-root override; equivalent to spawning with `cwd:`. |
| `-c key=value` | TOML config overrides — used for `model_reasoning_effort` (the Claude `--effort` equivalent). |

**Stdin**: codex reads stdin until EOF in addition to the positional
`PROMPT`. Our wrapper passes the prompt as a single argv arg AND closes
stdin from `/dev/null` so codex doesn't hang waiting for user input.

**Streaming**: `--json` emits each event on its own line as soon as
the agent loop produces it — true streaming, not buffered. Verified
via live probe (item.started for command_execution arrives before
item.completed).

**MCP support**: yes — `codex mcp` configures external MCP servers,
declared in `config.toml`'s `[mcp_servers.*]` blocks. Out of scope for
PoC (already noted in issue body — VIB-195 followup).

**Session resume**: yes — `codex exec resume <thread_id>` and
`--last`. Maps onto our `--continue`/`--resume` pattern when we wire
multi-turn (already deferred per issue body).

## 4. Model selection

- **Default model**: read from `~/.codex/config.toml` `model = "..."`.
  On this host: `gpt-5.4`.
- **Per-turn override**: `-m <id>`.
- **Reasoning effort**: `-c model_reasoning_effort="high"` (Claude
  `--effort` equivalent). Possible values per Codex source: `minimal`,
  `low`, `medium`, `high`. Default is `medium` for GPT-5 family.
- **Reasoning text exposure**: even with
  `show_raw_agent_reasoning=true`, `exec --json` does NOT surface
  reasoning content as JSONL events — only the token *count* lands in
  `turn.completed.usage.reasoning_output_tokens`. The reasoning itself
  is internal-only at the Responses-API layer. Practical implication:
  Codex turns surface a "thinking-when-present" UI only via a
  `Custom { name:"thinking", value:"…"}` synthetic-summary event we
  could synthesize from token count, but that is NOT real thinking
  text and the PoC does not emit it. UI structural equivalence is
  preserved on the tool-card and text-bubble axes; the thinking axis
  is degraded for Codex by upstream choice. **Flagged for
  followup** (vib-195-followup-thinking).
- **Cost ceiling**: `-c <budget>` overrides per
  `~/.codex/config.toml`. Not in PoC scope.
- **Dynamic model discovery**: Codex exposes `~/.codex/models_cache.json`
  (152 KB on this host) which lists all available provider models with
  full metadata. Our `codex-exec.sh --list-models` wrapper parses this
  cache first; falls back to `["gpt-5.4", "gpt-5.5", "o3"]` if the cache
  is missing or unreadable. (Memory `feedback_dynamic_model_discovery.md`
  — probe first, fallback last.)

## 5. Side-by-side comparison (Claude / agy / Codex)

| Axis | Claude `--output-format=stream-json` | agy transcript-tail | Codex `exec --json` |
|---|---|---|---|
| **Streaming substrate** | stdout JSONL, partial-token granularity | filesystem JSONL (`~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript.jsonl`), step granularity | stdout JSONL, **item granularity** |
| **Auth** | `claude login` (Anthropic OAuth) → `~/.claude/` | agy login (Google OAuth via keyring) | `codex login` (ChatGPT OAuth) → `~/.codex/auth.json` OR `OPENAI_API_KEY` |
| **Headless flag** | `--dangerously-skip-permissions` | (none — agy auto-skips in print mode) | `--dangerously-bypass-approvals-and-sandbox` + `--skip-git-repo-check` + `--sandbox` |
| **Event shape** | `{type:"stream_event", event:{type, content_block, delta, index}}` (Anthropic Responses API echo) | `{step_index, source, type, status, content?, thinking?, tool_calls?}` | `{type:"thread.started" \| "turn.started" \| "item.started" \| "item.completed" \| "turn.completed", ...}` |
| **Message id** | `message_start.message.id` | synthesised `agy-<uuid>` | synthesised `codex-<thread_id>` |
| **Text granularity** | token-level deltas | step-level (one `content`) | item-level (full `agent_message.text` per item) |
| **Tool dispatch** | `content_block_start{tool_use,id,name}` + `input_json_delta` chunks | `PLANNER_RESPONSE{tool_calls:[…]}` | `item.started{type:"command_execution",id,command}` / `item.started{type:"file_change",id,changes}` |
| **Tool result** | `user{content:[tool_result, tool_use_id, content]}` | `LIST_DIRECTORY` / `RUN_COMMAND` / … (positional FIFO match) | `item.completed{type:"command_execution",id,aggregated_output,exit_code,status}` (id-matched to dispatch) |
| **Result id correlation** | `tool_use.id` ↔ `tool_result.tool_use_id` | none — positional FIFO | **explicit `item.id`** (cleaner than both) |
| **Thinking surface** | `thinking_delta` events when model produces them | sporadic `thinking` field on PLANNER_RESPONSE steps | **not exposed via `exec --json`** (only token count) |
| **Terminal** | `result{subtype:"success"\|"error"}` | exit code + drained tail | `turn.completed{usage:{…}}` + exit code |

**Adapter implication**: Codex's event vocabulary is the **smallest**
of the three. Item ids correlate dispatch and result without
positional matching, so the parser is simpler than agy's. Step
granularity is similar to agy (no token-level streaming today),
which matches user expectations after agy.

## 6. Where the adapter lives

| File | Role |
|---|---|
| `.holicode/scripts/codex-exec.sh` | Wrapper script. Modes: default (`--prompt`) and `--list-models`. Auto-passes `--json` and the trio of headless flags. Mirrors `agy-exec.sh` shape. |
| `experiments/agent-shell/server/codex-transcript.ts` | Per-line parser. Translates a single codex JSONL event into 0+ Claude `stream_event` / `user` / `result` lines that flow through the existing parser → Emitter pipeline. |
| `experiments/agent-shell/server/spawn-codex.ts` | Adapter. Spawns the wrapper, wires stdout/stderr drains, yields synthesised JSONL through the standard `SpawnHandle` shape. |
| `experiments/agent-shell/server/codex-transcript-MAPPING.md` | The contract (see adjacent file). |
| `experiments/agent-shell/server/event-sources.ts` | (extended) Adds `stdoutJsonlSource` — a small JSONL-line splitter wrapped around a `ReadableStream`, paired with a `parseLine` callback. Lets `spawn-codex.ts` reuse the universal source pattern without inventing a fourth strategy. |
| `experiments/agent-shell/server/env.ts` | Extends `executor` enum from `'claude'\|'agy'` to `'claude'\|'agy'\|'codex'`. Adds `CODEX_WRAPPER`, `CODEX_BIN`, `CODEX_MODEL`, `CODEX_EFFORT` env vars. |
| `experiments/agent-shell/server/spawn.ts` | Adds the `executor === 'codex'` dispatch branch. |
| `experiments/agent-shell/server/executor-models.ts` | Adds `listCodexModels()` + `CODEX_FALLBACK_MODELS`. |
| `experiments/agent-shell/test/fixtures/codex/*.jsonl` | Three real fixtures: `real-simple-greeting`, `real-rich-tool-use`, `real-math-reasoning` (the latter pinned to capture a zero-tool-call regression). |
| `experiments/agent-shell/test/codex-adapter.test.ts` | Unit tests mirroring `agy-adapter.test.ts`. |

## 7. Wisdom carried forward (per issue body §"CRITICAL wisdom")

1. **CLI-only path** — no direct-OpenAI-API fallback. The wrapper is
   the single seam; if it fails, we surface `RunError`. ✓
2. **Default executor unchanged** — `AGENT_SHELL_EXECUTOR=claude` and
   `=agy` paths are not touched. Codex is gated behind
   `=codex`. ✓
3. **Live smoke is non-negotiable** — three real probes saved as
   regression fixtures BEFORE writing the parser. Adapter live-smoke
   verified end-to-end on this host (see §9). ✓
4. **Compare with Claude** — full side-by-side table above + dedicated
   MAPPING.md doc. ✓
5. **PTY wrap** — codex CLI is a clean stdio binary (Rust, ratatui
   only on `codex` interactive TUI, NOT on `codex exec`). No PTY
   needed. Confirmed by raw `Bun.spawn` working with stdin piped
   from `/dev/null`. ✓
6. **Bash `set -e` foot-gun** — wrapper uses `if/then/fi` for all
   conditional execution, never `[[ ]] && cmd` as a last fn line. ✓
7. **Dynamic model discovery** — `--list-models` reads
   `~/.codex/models_cache.json` first; hardcoded fallback only on
   probe miss. ✓
8. **OAuth/token expiry awareness** — ChatGPT OAuth tokens auto-refresh
   on `exec` calls. If refresh fails, codex exits non-zero with stderr
   banner; our adapter surfaces stderr tail as `RunError` (same path
   as auth lapse). Documented in `codex-exec.sh`'s `--help`. ✓
9. **Silent failure detection** — codex 0.130.0 does NOT exhibit the
   agy "exit 0 + empty stdout" silent-failure mode; auth lapse →
   non-zero exit with banner. Adapter still defensively emits a
   `RunError` synth if `turn.completed` never lands (defence-in-depth).
   ✓
10. **Real fixtures** — three live fixtures saved + tested. Parser
    written against them, not against invented shapes. ✓
11. **HOL-659 positioning** — vendor-agnostic; same UX surface as
    Claude. ✓
12. **Model ID precision** — fallback list uses exact CLI ids
    (`gpt-5.4`, `gpt-5.5`, `o3`). The runtime probe surfaces the full
    cache verbatim. ✓

## 8. NOT in scope (deferred, file follow-ups if surfaced)

- Multi-turn `codex exec resume <thread_id>` integration. Today every
  HoliChat turn spawns a fresh codex thread. Maps cleanly onto the
  existing `resume`/`session_id` plumbing — sibling issue to file.
- MCP passthrough. Codex supports MCP servers via `config.toml`; the
  adapter does not touch this layer.
- Tool-call permission flow. We use
  `--dangerously-bypass-approvals-and-sandbox` for the PoC; per-turn
  user-driven approvals are a separate UX surface.
- Reasoning text surfacing (vib-195-followup-thinking) — blocked by
  upstream (Codex doesn't emit reasoning text via `exec --json`).
- Executor picker UI — sibling VIB-197.

## 9. Live-smoke evidence

Three real `codex exec --json` runs were captured before the parser
was written:

```text
$ codex exec --json --sandbox read-only --skip-git-repo-check \
    --dangerously-bypass-approvals-and-sandbox 'Say hi in one short sentence.'
{"type":"thread.started","thread_id":"019e46a8-…"}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Hi."}}
{"type":"turn.completed","usage":{…}}
```

Plus the rich-tool-use fixture (3× command_execution + 1× file_change
+ 3× agent_message) and the math-reasoning fixture (1× agent_message
with `reasoning_output_tokens: 64`).

All three are at `experiments/agent-shell/test/fixtures/codex/`
and are loaded by `codex-adapter.test.ts` for regression.

Final end-to-end live smoke (HoliChat → codex → UI): see the recipe
in `codex-transcript-MAPPING.md` §"Live smoke recipe".

## 10. Recommendation

**proceed-full**. Codex CLI's `exec --json` is the cleanest of the
three executors to wire. The PoC delivers:

- Tool cards on `command_execution` and `file_change` items, opening
  on `item.started` and closing with their `aggregated_output` on
  `item.completed` — structurally identical to Claude's tool-card UX.
- Intermediate text rendering — each `agent_message` item lands as a
  text bubble, interleaved with tool cards in event order.
- Result correlation by `item.id` (explicit) instead of positional —
  more robust than agy.
- Graceful auth-lapse surfacing via stderr tail → `RunError`.

The deferred items (multi-turn resume, MCP passthrough, reasoning text
surfacing) are independently scoped and do not block day-one V1.
