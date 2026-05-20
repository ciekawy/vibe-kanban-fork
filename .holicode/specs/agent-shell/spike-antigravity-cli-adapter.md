# VIB-191 Spike + PoC — Antigravity CLI (`agy`) adapter for HoliChat

| Field | Value |
|---|---|
| Issue | VIB-191 |
| Parent | VIB-98 (agent-shell v0.1) |
| Related | VIB-186 / VIB-187 / VIB-189 / VIB-190 (multi-executor positioning canon), VIB-188 (DCE wrapper pattern + Spectre.Console PTY gotcha), VIB-174 (VK live co-drive, executor abstraction touch point) |
| Phase | Validation spike + minimal PoC (docs + code) |
| Status | spike-complete + PoC live (single-turn happy-path); awaiting orchestrator review |
| Branch | `vk/0b23-vib-191-antigrav` (PR target: `feature/agent-shell-poc`) |
| Time-box | 4 h (research 1 h + PoC 2-3 h) — actual ~3 h |
| Today's date | 2026-05-20 (day-after Antigravity 2.0 launch) |
| `agy` version probed | `1.0.0` (initial release, 2026-05-19) |

---

## 1. Install

### Canonical install (Linux Coder workspace)

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

The installer drops the binary at `~/.local/bin/agy` and prints PATH guidance. On this Coder workspace the binary was already present at `/home/coder/.local/bin/agy` (pre-installed image), so the wrapper recipe documents the install command but does not run it.

Verification:

```bash
$ agy install --skip-aliases --skip-path
✅ Antigravity CLI installed successfully at /home/coder/.local/bin/agy
$ which agy && agy --version  # NB: --version is unknown; `agy install` re-reports the path
/home/coder/.local/bin/agy
1.0.0  # via implicit version banner from `install` re-run
```

`agy --version` is **not** a flag — `--version` falls through to print mode (the binary tries to "version" as a prompt). `agy changelog` is the only sub-command that prints the version line without needing a TTY:

```bash
$ agy changelog
1.0.0:
· Initial release of the Antigravity CLI.
```

### Other distribution channels

- **Windows PowerShell**: `irm https://antigravity.google/cli/install.ps1 | iex`
- **Windows CMD**: `curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd`
- **License / ToS**: per the migration announcement, free for Google AI Pro/Ultra users; paid GCP project linkage for enterprise. No standalone OSS licence visible. Embedded redistribution = blocked until clarified upstream — HoliChat must ship the wrapper + install instruction, never the binary.

---

## 2. Auth model

| Aspect | Finding |
|---|---|
| Default flow | Browser OAuth via Google account; credentials cached in system keyring + `~/.gemini/config/projects/<uuid>.json`. |
| Headless (SSH / Coder) | The Google docs say `agy` detects SSH and prints an authorization URL to complete on a local machine — token pickup happens automatically afterwards. |
| API-key alternative | None visible at v1.0.0 — Gemini API keys are not surfaced as a flag. |
| This workspace | `agy --print` worked out-of-the-box, no auth prompt. Inferred: the Coder image ships with a pre-warmed Google credential (likely via the IDE counterpart's auth or a pre-existing `~/.gemini/config/projects/`). **Verified working** but the auth state is **not portable** between workspaces. |
| Local-state directory | `agy --print` materialises a `.antigravitycli/` directory in the spawn cwd, containing symlinks to `~/.gemini/config/projects/<uuid>.json`. **Gitignored** (this PR adds the rule). |
| HoliChat embedding | The backend spawns the wrapper; the wrapper inherits `~/.gemini/config/` of the running user. No tokens flow through HoliChat code paths — `.gitignore`'s `*.token` rule is unchanged. |

**Risk acknowledged**: a deployment without an authenticated `agy` will fail at the first turn with a non-zero exit. The PoC surfaces this via the `result/error` synthetic line → `RunError` AG-UI event; no special handling beyond the generic claude error path. A follow-up should add a dedicated auth-precheck endpoint (out of scope here).

---

## 3. Invocation surface

`agy 1.0.0` top-level help:

```
Usage of agy:
  --add-dir                       Add a directory to the workspace (repeatable)
  -c, --continue                  Continue the most recent conversation
  --conversation                  Resume a previous conversation by ID
  --dangerously-skip-permissions  Auto-approve all tool permission requests
  -i, --prompt-interactive        Run an initial prompt interactively and continue
  --log-file                      Override CLI log file path
  -p, --print                     Run a single prompt non-interactively, print response
  --print-timeout                 Timeout for print mode wait (default 5m0s)
  --prompt                        Alias for --print
  --sandbox                       Run in a sandbox with terminal restrictions enabled

Available subcommands:
  changelog  install  plugin  update
```

### Headless behaviour

| Operation | Works headless? | Notes |
|---|---|---|
| `agy --print "prompt"` | ✅ yes | Plain-text output, no JSON. ~5-7s typical TTFB on a short prompt. |
| `agy --conversation <id>` | ✅ yes (paired with `--print`) | Resume — not exercised in PoC. |
| `agy --continue` | ✅ yes | Resume most recent. |
| `agy install --skip-*` | ✅ yes | Confirms binary path. |
| `agy changelog` | ✅ yes | Plain-text version banner. |
| `agy models`, `agy model`, `agy info`, `agy version` | ❌ TTY required | All fail with `bubbletea: error opening TTY: bubbletea: could not open TTY: open /dev/tty: no such device or address`. |
| `agy plugin list` | partial | `plugin` is the only subcommand whose own help prints without TTY (see `agy plugin help`), but the actual `list` / `install` flows interact with a TUI. |

**Implication**: any future feature beyond "print one prompt, get one response" needs a PTY wrap (`script -qefc CMD /dev/null`) — same gotcha as VIB-188's DCE wrapper. The PoC explicitly **does not** wrap, because `--print` is clean under non-TTY.

### Streaming + output format

`agy --print` **buffers** the full response and prints it on completion. There is **no** `--output-format=json`, **no** `--stream`, **no** SSE. Verified by:

```bash
$ time agy --print "count from 1 to 5, one number per line"
1
2
3
4
5

I have counted from 1 to 5, with each number on its own line as requested.

real    0m5.352s
```

The whole response landed in one read; `tee` confirms no progressive flush. This is the central PoC-design constraint that drives the synthesis approach in §6.

### MCP / tool calling

- No `mcp` flag visible at v1.0.0.
- `--dangerously-skip-permissions` exists but only matters for `-i` / `--prompt-interactive` (tool approval prompts). In `--print` mode, no tool calls were observed in any test prompt.
- The Antigravity 2.0 announcement claims "Agent Skills, Hooks, Subagents, Plugins" parity with the Gemini CLI surface, but the v1.0.0 CLI exposes only `plugin {install,list,...}` headlessly (and only enumeration works without TTY).

**Conclusion**: tool-call interop with HoliChat is **not feasible at v1.0.0** through `--print`. The PoC explicitly skips tool surfacing.

### Model selection

**There is no `--model` flag in v1.0.0.** No subcommand surfaces a model list headlessly. Asking the model itself yielded a hallucinated list (`gemini-1.5-pro`, `gemini-1.0-pro`, …) — unusable for discovery. See §6.4 for how the addendum's dynamic-discovery requirement is satisfied via probe + fallback.

---

## 4. Comparison with Claude Code CLI

| Concept | Claude Code (`claude`) | Antigravity (`agy` 1.0.0) | Adapter complexity |
|---|---|---|---|
| One-shot prompt | `--print --output-format=stream-json --include-partial-messages` | `--print "<prompt>"` | trivial |
| Streaming output | NDJSON `stream_event` lines with `message_start`/`content_block_*`/`message_stop` | none — single buffered text response | **synthesise** stream-json (§6) |
| Tool calls visible to host | `tool_use` content blocks + `input_json_delta` partials | not surfaced via `--print` | dropped for PoC |
| Thinking blocks | `thinking_delta` events | not surfaced | dropped for PoC |
| Multi-turn resume | `--resume <uuid>` (after first spawn) | `--conversation <id>` or `--continue` | follow-up |
| Session id mapping | `--session-id <uuid>` initialises, then `--resume <uuid>` | `--conversation <id>` (id is agy-managed) | follow-up — needs id-mapping table |
| Cancel mid-turn | SIGTERM (cli buffers) | SIGTERM works; full response or partial buffered text is lost | same `cancel()` shape |
| Model selection | `--model <id>` | none in v1.0.0 | upstream gap |
| MCP servers | yes | not headlessly exposed | upstream gap |
| Sandbox | n/a (relies on `--dangerously-skip-permissions`) | `--sandbox` flag (not exercised) | future toggle |
| `--add-dir` workspace | n/a (uses cwd) | repeatable flag | trivial pass-through |
| TTY requirements | none for `--print` | TTY-only for subcommands | PTY wrap on demand |

**Adapter complexity verdict: S (Small).** The print-only PoC is ~250 LOC of new TypeScript + a 100-line bash wrapper. The big M/L upgrades (tool calls, streaming, MCP) are blocked on upstream `agy` features, not on our adapter shape.

---

## 5. Comparison with Codex / OpenCode / Gemini-CLI

| Executor | Status in HoliChat | Overlap with `agy` |
|---|---|---|
| Claude Code | shipped in agent-shell v0.1 | none — different vendor |
| Codex (OpenAI) | tracked but unimplemented in agent-shell | none — different vendor |
| OpenCode | community-validated for HoliChat (VIB-189 amendment), unimplemented | OpenCode wraps multiple providers; potential future overlap if OpenCode adds an Antigravity adapter |
| Gemini CLI (legacy) | not integrated in agent-shell | **superseded** — Google is sunsetting Gemini CLI 2026-06-18 in favour of `agy` |
| **`agy`** | **PoC landed here** | the replacement for Gemini CLI; no overlap with Claude/Codex |

**`agy` is NOT redundant** with anything HoliChat currently ships. It is the canonical post-2026-06-18 Google entry point. Adding it now positions HoliChat ahead of the deprecation deadline.

---

## 6. PoC implementation

### 6.1 Files added / modified

```
.gitignore                                                 # +5 lines (.antigravitycli/)
.holicode/scripts/agy-exec.sh                              # NEW — 110 lines
experiments/agent-shell/server/env.ts                      # +16 lines (executor, agyWrapper)
experiments/agent-shell/server/executor-models.ts          # NEW — 105 lines
experiments/agent-shell/server/spawn-agy.ts                # NEW — 165 lines
experiments/agent-shell/server/spawn.ts                    # +10 lines (dispatch)
experiments/agent-shell/test/agy-adapter.test.ts           # NEW — 175 lines, 14 tests
.holicode/specs/agent-shell/spike-antigravity-cli-adapter.md  # this doc
```

### 6.2 Architecture

```
HoliChat backend (Bun+Hono)
   │
   │  POST /api/sessions/:id/messages {text:"hi"}
   ▼
runTurn() ─► spawnClaude() ─► env.executor=='agy'? ─► spawnAgy()
                                                          │
                                                          ▼
                                .holicode/scripts/agy-exec.sh --prompt "hi" --cwd <cwd>
                                                          │
                                                          ▼
                                                 agy --print "hi"  →  "OK\n"
                                                          │
                                                          ▼
                            synthesiseAguiStream() yields chunked stream_event lines
                            (partial-mode, ≤ MAX_DELTA_CHARS per text_delta):
                              {"type":"stream_event","event":{"type":"message_start",
                                  "message":{"id":"agy-<uuid>"}}}\n
                              {"type":"stream_event","event":{"type":"content_block_start",
                                  "index":0,"content_block":{"type":"text"}}}\n
                              {"type":"stream_event","event":{"type":"content_block_delta",
                                  "index":0,"delta":{"type":"text_delta","text":"OK\n"}}}\n
                              ...(more text_delta lines if response > 1 MiB)...
                              {"type":"stream_event","event":{"type":"content_block_stop",
                                  "index":0}}\n
                              {"type":"stream_event","event":{"type":"message_stop"}}\n
                              {"type":"result","subtype":"success"}\n
                                                          │
                                                          ▼
                            LineBuffer ─► parser.ts ─► agui.ts (partial-message mode,
                                                          handleStreamEvent)
                                                          │
                                                          ▼
                            TextMessageStart{assistant} → TextMessageContent (per chunk)
                            → TextMessageEnd → RunFinished{success}
```

The synthesis approach was chosen over a parser-side branch (whose alternative would have required `parser.ts` to also know about a "plain text mode") because the existing `handleStreamEvent` path in `agui.ts` is already exactly what we need for chunked text delivery. We pay zero coupling cost on the downstream side.

**Why partial-mode, not whole-message mode**: the round-1 implementation synthesised a single `assistant` line containing the entire text. That fails deterministically for responses ≥ 16 MiB because `parser.ts:MAX_LINE_BYTES` rejects oversized lines (VIB-191 round-1 review finding #2). Partial-mode is line-bounded by per-chunk `text_delta` records (`MAX_DELTA_CHARS = 1 MiB chars`), so no single line ever approaches the cap regardless of response length. Trade-off: 4 extra envelope lines (message_start/content_block_start/content_block_stop/message_stop) per turn — negligible.

**Cancel suppression** (VIB-191 round-1 review finding #1): on adapter-initiated cancel (`spawnAgy().cancel()` → `killed = true`), `synthesiseAguiStream` yields nothing terminal. The route's `emitter.cancel()` has already finalised the SSE side with `RunFinished{cancelled}`; a synthetic `result/error` afterwards would have caused `routes.ts:handleLine` to log a misleading `session_failed` to the JSONL trace (the Claude path stays clean because the real `claude` CLI doesn't emit a final result on SIGTERM, so there's no late line to mis-classify).

### 6.3 Wrapper script

`.holicode/scripts/agy-exec.sh` mirrors the VIB-188 DCE wrapper pattern:

- safety: no token argv (agy uses keyring), no in-repo cred paths, bash `set -euo pipefail` with `if/then/fi` for set-e safety per CLAUDE.md
- flag normalisation: `--prompt`, `--cwd`, `--conversation`, `--print-timeout`, `--list-models`
- bin probe with helpful failure message including the install command

```bash
$ .holicode/scripts/agy-exec.sh --prompt "respond with exactly one word: OK"
OK
$ .holicode/scripts/agy-exec.sh --list-models   # → stdout: empty, exit 3
[agy-wrapper] no headless model surface in agy 1.0.0 — signalling fallback via exit 3
[agy-wrapper]   (operator-visible fallback list: gemini-3.5-flash)
$ echo $?
3
```

The wrapper's fallback path was originally designed to print the
hardcoded list and exit 0, but that caused the backend
`listAgyModels()` to misclassify the result as `source: 'probe'`
(VIB-191 round-1 review finding #3). The post-review behaviour is:
print the list to **stderr** (operator-visible only), keep **stdout
empty**, and exit non-zero. The backend now owns the canonical
fallback list and tags it as `source: 'fallback'` correctly. The
operator-visible stderr line is informational; CI / programmatic
callers only consume stdout + exit code.

### 6.4 Dynamic model discovery (per addendum)

`executor-models.ts:listAgyModels()` runs the wrapper's `--list-models` mode and parses the output:

1. Probe attempts (in the wrapper, transparent to the backend):
   - `agy models list --json` — fails today (TTY required + no such subcommand)
   - `agy --list-models` — fails today (unknown flag)
2. When the probe fails (the universal path on agy 1.0.0), the wrapper exits **non-zero (exit 3)** with stdout empty (the operator-visible fallback list is logged to stderr only).
3. Backend's `listAgyModels()` sees the non-zero exit + empty stdout, returns its own canonical fallback list `AGY_FALLBACK_MODELS = ['gemini-3.5-flash']`, and tags every entry as `{id, source: 'fallback'}`. The fallback list lives in `executor-models.ts` (single source of truth); the wrapper's `DEFAULT_MODEL_FALLBACK` array is purely for operator-visible stderr logging.

This split — wrapper signals **"probe vs fallback"** via exit code, backend owns the canonical fallback list and the provenance tag — was introduced in VIB-191 round-1 review finding #3. The earlier implementation had the wrapper print the fallback list with exit 0, which made `listAgyModels()` misclassify it as `source: 'probe'` (matching the "probe succeeded" branch).

**Tested fallback paths** (`test/agy-adapter.test.ts`):

| Stub behaviour | Expected | Verified |
|---|---|---|
| Stub prints `model-a\nmodel-b` and exits 0 | `[{id:'model-a',source:'probe'},…]` | ✅ |
| Stub exits 1 | hardcoded `['gemini-3.5-flash']` as `source:'fallback'` | ✅ |
| Stub prints empty output and exits 0 | fallback | ✅ |
| `AGY_WRAPPER` points at a missing file | fallback (no exception escapes) | ✅ |
| **Real shipped wrapper** end-to-end on agy 1.0.0 | every entry tagged `source: 'fallback'` | ✅ |

`parseModelList()` also accepts (anticipatory) JSON shapes `[{id:…}, …]` and `{models:[…]}` so a future `agy` release that adds a JSON model surface can be wired with a one-line change in the wrapper.

**Upstream gap documented**: agy 1.0.0 has no headless model surface. The wrapper's probe will become the integration seam the day Google adds one. Until then `source: 'fallback'` is the only honest answer.

### 6.5 Backend env surface

| Var | Default | Purpose |
|---|---|---|
| `AGENT_SHELL_EXECUTOR` | `claude` | Switch executor. `agy` opts into the Antigravity adapter; anything else (incl. typos) falls back to `claude`. |
| `AGY_BIN` | `agy` (PATH lookup) | Override the agy binary path inside the wrapper. |
| `AGY_WRAPPER` | `<repo>/.holicode/scripts/agy-exec.sh` (resolved relative to `spawn-agy.ts`) | Override the wrapper path. Used by unit tests with stub wrappers. |

### 6.6 End-to-end smoke test (manual, this run)

```bash
# Terminal 1
cd experiments/agent-shell
AGENT_SHELL_BACKEND_PORT=5681 AGENT_SHELL_EXECUTOR=agy bun run server/main.ts

# Terminal 2
curl -s -X POST http://localhost:5681/api/sessions \
  -H 'Content-Type: application/json' \
  -d '{"cwd":"/tmp/agy-smoke-cwd"}'           # → {session_id:"<id>", ...}

curl -s -X POST "http://localhost:5681/api/sessions/<id>/messages" \
  -H 'Content-Type: application/json' \
  -d '{"text":"reply with exactly the word OK"}'

# Watch status flip running → ready (~6-8s for a short prompt)
curl -s "http://localhost:5681/api/sessions/<id>"

# Inspect the JSONL — full AG-UI event trace
cat .sessions/<id>.jsonl
```

Actual JSONL trace captured post-round-1-fix (verbatim, 19 entries; reformatted for legibility). Note the partial-mode chunked shape introduced by the round-1 review fix #2 — `stream_event` records bracket the response so no single JSONL line can exceed `parser.ts:MAX_LINE_BYTES`:

```jsonc
{kind:"session_started", cwd:"/tmp/agy-smoke-cwd-r2", id:"4ce5bad5-…"}
{kind:"turn_started",    runId:"turn-e31782b0-…", text:"reply with exactly the word OK"}
{kind:"agui_event", event:{type:"RunStarted",       threadId:"4ce5bad5-…", runId:"turn-…"}}
{kind:"agui_event", event:{type:"TextMessageStart", messageId:"u-…",       role:"user"}}
{kind:"agui_event", event:{type:"TextMessageContent",messageId:"u-…",      delta:"reply with…"}}
{kind:"agui_event", event:{type:"TextMessageEnd",   messageId:"u-…"}}
{kind:"spawn",      runId:"turn-…",
                    argv:[".holicode/scripts/agy-exec.sh","--prompt","…","--cwd","/tmp/agy-smoke-cwd-r2"],
                    resume:false}
{kind:"cli_line",   line:{type:"stream_event", event:{type:"message_start",
                          message:{id:"agy-414059d7-…"}}}}
{kind:"cli_line",   line:{type:"stream_event", event:{type:"content_block_start",
                          index:0, content_block:{type:"text"}}}}
{kind:"agui_event", event:{type:"TextMessageStart",  messageId:"agy-414059d7-…", role:"assistant"}}
{kind:"cli_line",   line:{type:"stream_event", event:{type:"content_block_delta",
                          index:0, delta:{type:"text_delta", text:"OK\n"}}}}
{kind:"agui_event", event:{type:"TextMessageContent",messageId:"agy-414059d7-…", delta:"OK\n"}}
{kind:"cli_line",   line:{type:"stream_event", event:{type:"content_block_stop", index:0}}}
{kind:"cli_line",   line:{type:"stream_event", event:{type:"message_stop"}}}
{kind:"agui_event", event:{type:"TextMessageEnd",    messageId:"agy-414059d7-…"}}
{kind:"cli_line",   line:{type:"result", subtype:"success"}}        // no `result:text` body
{kind:"agui_event", event:{type:"RunFinished", runId:"turn-…", outcome:{type:"success"}}}
{kind:"turn_ended", runId:"turn-…", status:"ready"}
{kind:"turn_summary", runId:"turn-…", had_thinking:false, had_tool_calls:false, output_text_chars:3}
```

**Wall clock**: session_started → turn_summary = 5.1s, of which ~5.0s is the agy print round-trip itself.

A long response (e.g. a 24 MiB text body — covered by the regression test in §6.7) would produce additional `content_block_delta` `cli_line`/`agui_event` pairs between `content_block_start` and `content_block_stop` (one delta pair per `MAX_DELTA_CHARS` slice). The shape of every other entry stays identical.

A browser screenshot is intentionally **not** included — the Coder workspace is headless. The JSONL above is the equivalent forensic evidence: every AG-UI event the frontend would render from the SSE channel is in the log. The reducer would render this as one user bubble ("reply with exactly the word OK") followed by one assistant bubble ("OK"), exactly as it would for Claude Code.

### 6.7 What still works on the Claude path

Sanity check — the original `claude` flow is **unchanged**:

- `spawnClaude()` continues to call `spawnRealClaude()` when `env.executor !== 'agy'`.
- `AGENT_SHELL_MOCK_FIXTURE` short-circuits both paths (test compatibility).
- All pre-existing unit tests still pass; the 2 `sse.test.ts` failures were present on `vk/0b23-vib-191-antigrav` before any of this work landed (confirmed by re-running the suite with my changes stashed). Full suite: 289 / 291.
- 19 unit tests in `test/agy-adapter.test.ts`: parseModelList variants, 5 listAgyModels paths (probe-success / non-zero-exit / empty-stdout / missing-wrapper / real-wrapper-end-to-end), synthesiseAguiStream branches (success / non-zero-error / synthetic-stderr-tail / empty-stdout-uniform-shape / cancel-suppression / cancel-false-passthrough / 24 MiB chunked size cap).

---

## 7. Out of scope (intentionally deferred)

- **Conversation resume**: `--conversation <id>` is supported by the wrapper but unmapped to the HoliChat session UUID. Currently every turn is a fresh agy session.
- **Tool-call surfacing**: agy 1.0.0 doesn't expose tool calls headlessly. Even if the model invokes tools internally, we see only the final text.
- **Thinking blocks / reasoning effort**: no agy equivalent.
- **Live streaming from `agy`**: `agy --print` is itself non-streaming — it buffers the full model response and prints on exit. The adapter therefore reads the full text first, THEN synthesises partial-mode `stream_event` records (`content_block_delta` × N) so the UI sees a progressive reveal of the response. This is "synthetic streaming over a buffered source" — the user-visible streaming is real, but it doesn't represent the model's actual generation rhythm. True live streaming will require `agy` to expose a JSON / SSE output flag upstream.
- **Model picker UI**: `listAgyModels()` exists in the backend but no UI wires it yet. Web `App.tsx` still has the hardcoded Claude `MODEL_OPTIONS` array — refactoring it to consume `listExecutorModels(executor)` from the backend is the natural follow-up (see §8).
- **MCP passthrough**: blocked on upstream agy surface.
- **Cancel-mid-turn parity (real CLI)**: a unit-level regression test asserts that `synthesiseAguiStream` suppresses all terminal output when `isCancelled()` is true (the round-1 fix #1). A full route-level cancel spec against the live agy binary (analogous to `test/e2e/real-claude/cancel-mid-turn.spec.ts`) is deferred to a follow-up — exercised at the synth layer here, not at the SSE layer.

---

## 8. Adapter-complexity estimate + recommendation

**Estimate**: **S (Small)** for what shipped here. **M** for the next milestone (conversation resume + cancel parity + UI model picker). **L** would be needed only if Google ships JSON output / tool surfacing in `agy`, at which point we'd revisit the synthesis layer.

**Recommendation**: **proceed-light**. The pluggable-executor interface is validated by a non-trivial second adapter. Ship VIB-191 as-is to unblock multi-vendor messaging in HoliChat OSS preview (HOL-658), and file follow-ups for the deferred surfaces in §7.

### Forward-looking principle (per addendum)

The dynamic model discovery seam in `executor-models.ts` is the **canonical pattern** for all future executor adapters in HoliChat. New executors MUST:

1. expose a `list<Executor>Models(): Promise<ModelInfo[]>` function;
2. attempt a runtime probe of the installed CLI (whatever surface it offers);
3. fall back to a small hardcoded list ONLY on probe failure, tagging entries with `source: 'fallback'`;
4. let the eventual UI consume the runtime result, never a build-pinned constant.

The existing Claude path still violates this (`routes.ts:ALLOWED_MODELS` is a constant) — that's an open debt to refactor under a separate ticket, NOT under VIB-191.

---

## 9. Follow-up issues to file

| Suggested issue | Why |
|---|---|
| "agy adapter: map HoliChat session uuid → agy `--conversation` id (resume parity)" | Enables multi-turn within a HoliChat session. |
| "Refactor Claude model picker to consume `executor-models.ts` (eliminate `ALLOWED_MODELS` constant)" | Apply VIB-191 addendum principle to the older Claude path. |
| "agy adapter: tool-call / thinking surfacing when upstream adds JSON output" | Future-blocked on Google. |
| "agy adapter: PTY wrap for `agy models list` / `plugin list` when upstream supports headless" | Tracking issue for the bubbletea-TTY gap. |
| "Real-`agy` Playwright smoke spec mirroring `real-claude-smoke.spec.ts`" | Land regression coverage for the agy path. |
| "agy adapter: documented auth precheck endpoint" | Today: turn fails at first message if `agy` is unauthenticated. A precheck endpoint would surface this earlier. |

---

## 10. Risk notes (from the dispatch)

| Risk | Status |
|---|---|
| agy may require browser OAuth on headless workspace → blocked at auth | **Not hit** — Coder workspace had a pre-warmed credential. Documented as fragile. |
| Gemini rate limit (HTTP 429) during PoC testing | Not hit — only ~6 print calls during smoke testing, well below any limit. |
| Sparse / churning docs | Hit. The Antigravity 2.0 announcement, migration guide, and CLI itself were the only authoritative sources; community signal (e.g. warp issue #11368) confirmed the rough shape. Version cited: `1.0.0` per `agy changelog`. |
| Spectre.Console PTY gotcha | Not hit (agy is Go/bubbletea-based, not .NET). However, bubbletea has its own TTY-required surface that bites every subcommand other than `--print` and `changelog`. Mitigation pattern (PTY wrap) is identical to VIB-188's. |
| Bash `set -e` foot-gun | Avoided — wrapper uses `if/then/fi` per CLAUDE.md guidance, no `[[ … ]] && cmd` at fn ends. |
| `bun install` triggers pnpm postinstall | Avoided — scoped install at `experiments/agent-shell/` only. |

---

## 11. References

- Antigravity 2.0 launch: <https://techcrunch.com/2026/05/19/google-launches-antigravity-2-0-with-an-updated-desktop-app-and-cli-tool-at-io-2026/>
- Google Developers blog (Gemini CLI → Antigravity CLI migration): <https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/>
- Antigravity CLI migration guide: <https://agentpedia.codes/blog/gemini-cli-to-antigravity-cli-migration>
- Warp tracking issue on agy: <https://github.com/warpdotdev/warp/issues/11368>
- Sibling spikes: `spike-cline-community-deep-dive.md` (VIB-189), `spike-oss-mvp-scope.md` (VIB-186), `spike-vk-discord-content-synthesis.md` (VIB-190)
- Wrapper pattern reference: `.holicode/scripts/discord-chat-export.sh` (VIB-188)
