# D3 — Multi-Executor Dispatch: Native Streams to AG-UI

> Research date: 2026-05-10. Sources cited inline as `[N]` at the bottom.
> Parent: VIB-143 / VIB-147 (Group D).
> **Foundation**: **VIB-52** / [`docs/research/area-a-cli-orchestration.md`](../../../../docs/research/area-a-cli-orchestration.md)
> (build-vs-adopt verdict + protocol convergence + executor inventory). This
> deliverable is the agent-shell-specific **adapter pattern**, not a re-inventory.

## TL;DR

agent-shell v0.1 ships **one bespoke JSONL adapter (Codex)** plus the existing
Claude Code adapter. The roadmap then follows the user-fixed priority order
(Codex → OpenCode → Gemini → Copilot CLI + gh-copilot → Qwen → Aider → Amp →
Kiro): v0.2 adds **OpenCode** (HTTP/SSE); v0.3 adds **Gemini** and
**Copilot CLI** behind a shared **`AcpAdapter`**; v0.4–v0.7 add Qwen, Aider,
Amp, Kiro in that order. Whether Qwen and Amp can share a single
`ClaudeStreamJsonAdapter` is a **hypothesis**, not a confirmed collapse, and
must be validated against fixtures before commitment. **gh-copilot is excluded**
(deprecated, EOL 2025-10-25).

The adapter pattern: one `ExecutorAdapter` interface, four implementation
families (`jsonl-stdio`, `http-sse`, `acp-stdio`, `pty`), all emitting a
common `AsyncIterable<AgUiEvent>`.

## 1. Native stream format per CLI (priority order)

| # | CLI | Headless flag | Wire format | Notes |
|---|---|---|---|---|
| 1 | **Codex** (`@openai/codex`) [1][2] | `codex exec --json` | NDJSON: `thread.started`, `turn.started`, `turn.completed` (`usage`), `turn.failed`, `item.started`, `item.completed`, `error`. Item subtypes: `agent_message`, `reasoning`, `command_execution`, `file_change`, `mcp_tool_call`, `web_search`, `plan_update`. | First-class JSONL **and** ACP |
| 2 | **OpenCode** [3][4] | `opencode serve` (default `:4096`) | HTTP + **SSE** (`/event` first emits `server.connected`, then bus events). OpenAPI 3.1 at `/doc`. `@opencode-ai/sdk` defines 40+ event types (session/message/part/permission/tool). | Headless server (not subprocess JSONL); also speaks ACP |
| 3 | **Gemini CLI** (`@google/gemini-cli`) [5][6] | `--output-format stream-json` (or `json`) | NDJSON: `init`, `message`, `tool_use`, `tool_result`, `result`. Also `--experimental-acp`. | Both JSONL and ACP |
| 4a | **Copilot CLI** (`@github/copilot-cli`) [7] | Interactive default; `-p/--prompt` non-interactive | **No public JSON output flag** (issue #52 open). PTY/text only at v2026-04. **ACP support shipped** (in registry). | ACP-only for structured events |
| 4b | **gh-copilot** (`gh copilot suggest/explain`) [8] | `gh copilot suggest -t shell …` | **Plain text only**, **deprecated, EOL 2025-10-25** | **Exclude from v1** |
| 5 | **Qwen Code** [9] | `--output-format stream-json` (alias `-o`) | NDJSON. Vendor docs claim it **mirrors Claude Code's stream-json schema**: `system`/`session_start`, `assistant`, `result`/`success`, plus `message_start`, `content_block_delta` with `--include-partial-messages`. **Fixture-level compatibility with Claude/Amp is a hypothesis, not yet validated.** | First-class JSONL |
| 6 | **Aider** [10] | `aider --message "…"` (one-shot) or unsupported Python SDK | **Plain text/markdown only.** No structured events. Long-lived chat per process. | PTY scrape or wrap |
| 7 | **Amp** (Sourcegraph) [11] | `amp --execute "…" --stream-json` | NDJSON; vendor manual claims Claude-Code-stream-json compatibility by default (`--stream-json-thinking` extends incompatibly). Bidirectional stdin via `--stream-json-input`. **Validate against Qwen/Claude fixtures before committing to a shared adapter.** | First-class JSONL |
| 8 | **Kiro** (Amazon) [12] | `kiro-cli --no-interactive`; `kiro-cli acp` for ACP over stdio | ACP JSON-RPC; ACP extensions for slash commands / MCP / sessions. | ACP-native |

## 2. ACP coverage (May 2026) [13]

The ACP Registry [13] lists **Claude Agent, Codex CLI, Gemini CLI, GitHub
Copilot, OpenCode**, plus Moonshot/Mistral and others. **Kiro** is *not* in
the Registry but ships ACP via `kiro-cli acp` per its own docs [12]. Of our 8
priorities, **5 are Registry-listed and a 6th (Kiro) is ACP-capable per
vendor docs**. **No ACP path documented**: Qwen Code, Aider, Amp, gh-copilot.

This collapses much of the long tail. A single **`AcpAdapter`** can drive
Codex, OpenCode, Gemini, Copilot CLI, and Kiro — distinguished only by binary
+ capability deltas — provided each vendor's ACP build stays current. Bespoke
parsing earns its keep when ACP is missing (Qwen/Aider/Amp) or when the
native stream is materially richer (Codex's `usage`, Amp's bidirectional
`--stream-json-input`).

## 3. Native event → AG-UI mapping (top 3, concrete)

AG-UI canonical events [14]: `RunStarted`, `RunFinished`, `RunError`,
`StepStarted/Finished`, `TextMessageStart/Content/End/Chunk`,
`ToolCallStart/Args/End/Result/Chunk`, `ReasoningStart/End/MessageStart/Content/End/Chunk/EncryptedValue`,
`StateSnapshot`, `StateDelta` (JSON-Patch), `MessagesSnapshot`, `Custom`,
`MetaEvent` (Draft), `Raw`.

### 3a. Codex `--json` → AG-UI

| Codex event | AG-UI event | Notes |
|---|---|---|
| `thread.started` | `RunStarted` | `threadId` → `runId` |
| `turn.started` | `StepStarted` | step = one model turn |
| `turn.completed` | `StepFinished` + `MetaEvent`(usage) | usage tokens → `MetaEvent` (Draft); else `Custom` |
| `turn.failed` / `error` | `RunError` (+ `RunFinished` after) | terminal |
| `item.started` (`agent_message`) | `TextMessageStart` | `item.id` → `messageId` |
| `item.completed` (`agent_message`) | `TextMessageContent` + `TextMessageEnd` | full text only at completion in `--json` |
| `item.*` (`reasoning`) | `ReasoningStart`/`Content`/`End` | |
| `item.*` (`command_execution`/`file_change`/`mcp_tool_call`/`web_search`) | `ToolCallStart` → `ToolCallArgs` → `ToolCallResult` → `ToolCallEnd` | tool name = item subtype; `command`/`path`/`tool`/`query` → args |
| `item.*` (`plan_update`) | `Custom`(`type:"plan_update"`) | no AG-UI standard for plans |

### 3b. OpenCode SSE → AG-UI

| OpenCode bus event | AG-UI event |
|---|---|
| `server.connected` | (skip — connection ack) |
| `session.updated` (created) | `RunStarted` |
| `session.idle` | `RunFinished` |
| `session.error` | `RunError` |
| `message.updated` (assistant role) | `TextMessageStart` (then `End` on completion) |
| `message.part.updated` (text part) | `TextMessageContent` (delta) |
| `message.part.updated` (reasoning part) | `ReasoningMessageContent` |
| `message.part.updated` (tool part, `pending`/`running`) | `ToolCallStart` + `ToolCallArgs` |
| `message.part.updated` (tool part, `completed`) | `ToolCallResult` + `ToolCallEnd` |
| `permission.updated` | `Custom`(`type:"permission_request"`) — feeds HITL gate |
| `file.edited` | `StateDelta` (JSON-Patch) |

### 3c. Gemini `stream-json` → AG-UI

| Gemini event | AG-UI event | Notes |
|---|---|---|
| `init` | `RunStarted` | session id |
| `message` (assistant text chunk) | `TextMessageStart`/`Content`/`End` | bracket per turn |
| `tool_use` | `ToolCallStart` + `ToolCallArgs` | |
| `tool_result` | `ToolCallResult` + `ToolCallEnd` | |
| `result` | `RunFinished` (+ `MetaEvent` for usage) | terminal |

VK's existing Rust adapters are the authoritative oracles for parsing edge
cases — read them, don't re-derive:

- `crates/executors/src/executors/codex.rs` (746 LoC, `codex/normalize_logs.rs`)
- `crates/executors/src/executors/opencode.rs` (822 LoC, `opencode/sdk.rs`,
  `opencode/types.rs`)
- `crates/executors/src/executors/gemini.rs` (delegates via `--experimental-acp`
  to `AcpAgentHarness`)
- `crates/executors/src/executors/acp/` — generic ACP scaffolding, **direct
  precedent for the shared `AcpAdapter`**

## 4. Adapter pattern (TypeScript, Bun)

```ts
// experiments/agent-shell/src/executors/types.ts
import type { AgUiEvent } from '@ag-ui/core';

export interface SpawnOpts {
  prompt: string;
  cwd: string;
  env?: Record<string, string>;
  model?: string;
  approvals?: 'auto' | 'manual';
  signal?: AbortSignal;
}

export interface ExecutorSession {
  events: AsyncIterable<AgUiEvent>;     // single source of truth
  send(prompt: string): Promise<void>;  // multi-turn (no-op for one-shot)
  cancel(): Promise<void>;
  close(): Promise<void>;
}

export interface ExecutorAdapter {
  id: string;                           // 'codex' | 'opencode' | …
  capabilities: {
    multiTurn: boolean;
    approvals: boolean;
    nativeReasoning: boolean;
    transport: 'jsonl-stdio' | 'http-sse' | 'acp-stdio' | 'pty';
  };
  spawn(opts: SpawnOpts): Promise<ExecutorSession>;
}
```

Implementation families:

- **`jsonl-stdio`** (Codex, Qwen, Amp, optionally Gemini before ACP): `Bun.spawn`
  → readable stream → line splitter → typed parser → AG-UI mapper → events
  async generator.
- **`http-sse`** (OpenCode): `Bun.spawn('opencode serve --port 0 --print-port')`,
  parse bound port, `EventSource` (or `fetch` + ReadableStream) on `/event`,
  route bus events through mapper.
- **`acp-stdio`** (Gemini, Copilot CLI, Kiro, optionally Codex/OpenCode): one
  shared `AcpAdapter` using `@zed-industries/agent-client-protocol` TS SDK;
  `id` differs only in spawn command and capability flags. ACP `session/update`
  → AG-UI mapping is one piece of code, not eight.
- **`pty`** (Aider, gh-copilot if revived): `node-pty` + heuristic line classifier
  emitting `Custom` events. Last resort.

## 5. Auth / credentials matrix

| CLI | Mechanism |
|---|---|
| Codex | `codex login` (ChatGPT account or `OPENAI_API_KEY`) writes `~/.codex/auth.json` |
| OpenCode | `opencode auth` per provider; or env (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …); server password generated for HTTP API |
| Gemini | `gemini auth` (Google) or `GEMINI_API_KEY`; Vertex envs supported |
| Copilot CLI | `gh auth login` then `copilot` reuses GitHub creds; active subscription required |
| gh-copilot | `gh auth login` (deprecated path) |
| Qwen Code | `QWEN_API_KEY` (DashScope) or coding-plan login |
| Aider | per-provider env (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …) |
| Amp | `AMP_API_KEY` |
| Kiro | `KIRO_API_KEY` env, or interactive login |

agent-shell's adapter `spawn(opts)` must accept an env override so a single
backend instance can run multiple executors with different credentials.

## 6. Roadmap (priority-ordered, fixed)

The user-fixed priority order is:
**Codex → OpenCode → Gemini → Copilot CLI + gh-copilot → Qwen → Aider → Amp → Kiro**.
The roadmap below honours that sequence strictly. The only deviation is that
**gh-copilot is excluded** from implementation (deprecated, EOL 2025-10-25) —
it appears in the priority list but lands as a no-op exclusion note.

| Version | Adapter added | Strategy |
|---|---|---|
| **v0.1** | Claude Code (existing) + **Codex** | Bespoke JSONL adapter for Codex (richest events, stable schema). Validate AG-UI mapper end-to-end. |
| **v0.2** | **OpenCode** | HTTP/SSE adapter — different shape but easy because already structured. Use `@opencode-ai/sdk` directly; thin SSE→AG-UI mapper. |
| **v0.3** | **Gemini** + **Copilot CLI** (gh-copilot **excluded**) | Both via shared **`AcpAdapter`** (TS ACP SDK). Drop bespoke Gemini JSONL unless a capability gap appears. **Skip gh-copilot** — deprecated EOL 2025-10-25. |
| **v0.4** | **Qwen Code** | Bespoke `jsonl-stdio` adapter targeting Qwen's `--output-format stream-json`. Build a fixture corpus while doing this — it feeds the v0.6 hypothesis check. |
| **v0.5** | **Aider** | PTY scrape with `--message` one-shot mode, or thin Python wrapper (since the SDK is unsupported). New transport family (`pty`) is introduced here; budget accordingly. |
| **v0.6** | **Amp** | **Hypothesis to test before coding**: do the Qwen v0.4 fixtures replay cleanly through Amp's `--stream-json` output? If yes, refactor v0.4's adapter into a shared `ClaudeStreamJsonAdapter` parameterised by `id`/spawn command. If fixture diffs are non-trivial, ship Amp as its own `jsonl-stdio` adapter. **Decision gate**, not a foregone collapse. |
| **v0.7** | **Kiro** | `AcpAdapter` reuse, different binary. |

## 7. Risks per executor

- **PTY-only / unstructured**: `gh-copilot` (deprecated, exclude), `Aider`
  (text only), `Copilot CLI` until JSON ships (issue #52 still open). Mitigate
  via ACP path where possible.
- **Long-lived session lifecycle**: Aider holds chat across `--message`
  invocations or in interactive mode; doesn't fit one-shot
  `RunStarted/RunFinished` — model as long-running session with synthetic
  `StepStarted/Finished` per `--message`.
- **Schema drift**: Codex item subtypes, Gemini event names, Amp's
  `--stream-json-thinking` opt-in (Claude-Code-incompatible by design), Qwen's
  evolving partial-message fields. Mitigate by **pinning CLI versions per
  adapter** (Gemini already does: `@google/gemini-cli@0.29.3`) and adding a
  contract test per adapter that replays a recorded JSONL fixture and asserts
  AG-UI output.
- **ACP versioning**: TS SDK is `0.x`; the Registry just went live January
  2026 and adapters could break across minor versions. Vendor or pin
  `@zed-industries/agent-client-protocol`.
- **OpenCode port collision**: default `:4096` collides on concurrent runs;
  use `--port 0` and parse the bound port from the server's startup output.
- **AG-UI `MetaEvent` is Draft** [14]: token usage and approval-id round-tripping
  land in `Custom` events until standardized. Plan for a soft swap when
  `MetaEvent` graduates.

## 8. Recommendation

**Recommended for agent-shell v0.1 PoC**: Codex bespoke JSONL adapter +
existing Claude Code adapter, both emitting AG-UI.

**Defer to v0.2+** (in user-fixed priority order): OpenCode HTTP/SSE (v0.2),
shared `AcpAdapter` for Gemini + Copilot CLI (v0.3), Qwen bespoke JSONL (v0.4),
Aider PTY (v0.5), Amp — collapse-or-split decided at fixture time (v0.6),
Kiro `AcpAdapter` reuse (v0.7).

**SKIP**: gh-copilot (deprecated, EOL 2025-10-25). MCP-as-orchestration-channel
(see D2 — poor fit, not strictly impossible).

The architectural bet: ACP collapses the registry-listed CLIs into a single
shared `AcpAdapter`. The remaining tail (Qwen, Aider, Amp) needs bespoke
work; whether v0.4 + v0.6 share a `ClaudeStreamJsonAdapter` is an open
hypothesis to validate against fixtures, not a foregone optimisation. Even
so, the surface stays small: at most four adapter families across all 8 CLIs.

---

## Sources

[1] [Codex CLI reference](https://developers.openai.com/codex/cli/reference)
[2] [Codex Non-interactive mode](https://developers.openai.com/codex/noninteractive)
[3] [OpenCode Server docs](https://opencode.ai/docs/server/)
[4] [OpenCode SDK docs](https://opencode.ai/docs/sdk/)
[5] [Gemini CLI Headless mode](https://geminicli.com/docs/cli/headless/)
[6] [Gemini CLI PR #10883 — `stream-json` flag](https://github.com/google-gemini/gemini-cli/pull/10883)
[7] [github/copilot-cli + issue #52](https://github.com/github/copilot-cli/issues/52)
[8] [GitHub Copilot CLI deprecation — github/gh-copilot](https://github.com/github/gh-copilot)
[9] [Qwen Code Headless Mode](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)
[10] [Aider Scripting](https://aider.chat/docs/scripting.html)
[11] [Amp Owner's Manual — ampcode.com](https://ampcode.com/manual)
[12] [Kiro CLI ACP](https://kiro.dev/docs/cli/acp/) and [Kiro CLI 2.0 headless](https://kiro.dev/blog/cli-2-0/)
[13] [ACP Registry](https://agentclientprotocol.com/get-started/registry) and [agent-client-protocol repo](https://github.com/agentclientprotocol/agent-client-protocol)
[14] [AG-UI events spec](https://docs.ag-ui.com/concepts/events)
[15] **Foundation**: [`docs/research/area-a-cli-orchestration.md`](../../../../docs/research/area-a-cli-orchestration.md)

Cross-references inside this repo (oracle implementations — read for parsing
edge cases, do not duplicate):

- `crates/executors/src/executors/codex.rs` — Codex JSONL mapper
- `crates/executors/src/executors/opencode.rs`, `opencode/sdk.rs`, `opencode/types.rs` — HTTP/SSE
- `crates/executors/src/executors/gemini.rs` — `--experimental-acp` delegation
- `crates/executors/src/executors/acp/` — generic ACP scaffolding (precedent for shared `AcpAdapter`)
