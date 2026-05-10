# D2 — Lightweight Orchestration Tool: MCP vs Streamable Alternatives

> Research date: 2026-05-10. Sources cited inline as `[N]` at the bottom.
> Parent: VIB-143 / VIB-147 (Group D). Foundation: `docs/research/area-a-cli-orchestration.md`.

## TL;DR

For agent-shell's backend ↔ spawned-CLI control plane: **adopt
ACP (Agent Client Protocol)** via the official TS SDK. Keep AG-UI events as
the **egress wire format** to the React frontend. MCP could in principle be
adapted to this use case — nothing about it is structurally impossible — but
it is a **poor fit** with concrete costs (large unused surface, role inversion
overhead, weak native modelling of session lifecycle and permission flow).
ACP, by contrast, was purpose-built for the host ↔ agent direction agent-shell
needs, covers all 5 verbs we actually use, includes permission gating, and is
**the best default control-plane target** for the priority CLIs that already
support it (Claude Agent, Codex, Gemini, OpenCode, Copilot CLI per ACP
Registry; Kiro per its own docs) — and a plausible north star for the rest.

## 1. The five verbs agent-shell needs

```
spawn(executable, args, cwd, env)              → SessionId
prompt(SessionId, text)                        → AsyncIterable<Event>
cancel(SessionId)                              → void
event-stream out                               → tokens, tool calls, status
status(SessionId) / exitCode                   → terminal state
```

That is the entire backend ↔ CLI surface. Add **permission gating** as a
sixth verb (HITL approval for tool calls) and the surface is closed.

## 2. MCP feature surface (current spec: 2025-11-25)

MCP [1] is a JSON-RPC 2.0 protocol with stateful connections and a broad
LSP-style surface:

- Server: `tools/list`, `tools/call`, `resources/{list,read,subscribe,templates/list}`,
  `prompts/{list,get}`, plus `notifications/{tools,resources,prompts}/list_changed`.
- Client (server-can-call): `sampling/createMessage`, `roots/list`,
  `elicitation/create` (added 2025-06-18).
- Utilities: `initialize`, `ping`, `notifications/{progress,cancelled,message}`,
  tool annotations.

That's well over 20 RPCs. **Direction**: the standard MCP framing is that
servers expose *tools FOR an agent to call*. agent-shell wants the inverse —
it hosts the agent process and streams its work. One could in principle
invert the relationship (model each spawned CLI as a tool, model `prompt` as a
tool call, etc.), but the price is concrete and persistent: most of MCP's
surface stays unused, session lifecycle has to be encoded as bespoke metadata
on tool annotations, and permission flow does not map cleanly onto MCP's
sampling/elicitation roles. **Poor fit, not impossibility — but the fit cost
is high enough to disqualify it as the default control-plane choice.**

## 3. MCP Streamable HTTP transport — *is* "Anthropic's streamable HTTP"

The user's reference to "Anthropic's streamable HTTP tool spec" is the **MCP
Streamable HTTP transport** introduced in spec revision 2025-03-26 [2] and
made the production transport in 2025-06-18. Anthropic shipped Claude Code
remote-MCP support over it in June 2025 [3]. There is no separate Anthropic
spec.

Mechanics:
- Single endpoint (`/mcp`) accepting POST + GET.
- POST body = JSON-RPC message; response = plain JSON **or** `text/event-stream`
  SSE response containing JSON-RPC + progress notifications.
- GET opens server-initiated SSE.
- Session resumption via `Mcp-Session-Id` + `Last-Event-ID`.
- OAuth 2.1 friendly; replaces the deprecated dual-endpoint HTTP+SSE.

This is a transport improvement, not a feature reduction — Streamable HTTP
still carries the full MCP surface. The "lightness" the user is hoping for
is not in transport; it's in **scope**.

## 4. ACP (Agent Client Protocol) — Zed's protocol

JSON-RPC 2.0 over **stdio** (HTTP/WebSocket WIP) [4][5]. Methods (~15):

- **Lifecycle**: `initialize` (capability exchange).
- **Sessions**: `session/new`, `session/prompt`, `session/cancel`, `session/update`
  (agent → client streaming events: `agent_message_chunk`, `tool_call`,
  `tool_call_update`, `plan`), `session/list`, `session/resume`, `session/close`.
- **Permissions**: `session/request_permission` (agent → client gating).
- **Filesystem**: `fs/read_text_file`, `fs/write_text_file`.
- **Terminal**: `terminal/*`.

v0.12.2 (Apr 2026), backed by Zed + JetBrains. Rust/TS/Python/Java/Kotlin
SDKs. Reference agents shipping ACP **as of May 2026**: Gemini CLI, Claude
Agent (`claude-agent-acp`), Codex (`cola-io/codex-acp`), OpenCode
(`opencode acp`), Copilot CLI, Kiro. The ACP Registry went live January 2026.

This is **the exact 5-verb surface, plus permissions, plus filesystem
callbacks** — purpose-built for what agent-shell does.

## 5. AG-UI envelope (CopilotKit)

22 event types [6]: `RunStarted/Finished/Error`, `StepStarted/Finished`,
`TextMessage{Start,Content,End,Chunk}`, `ToolCall{Start,Args,End,Result,Chunk}`,
`State{Snapshot,Delta}`, `MessagesSnapshot`, `Reasoning*`, `Raw`, `Custom`,
`MetaEvent` (Draft).

**Critical**: AG-UI is **unidirectional, server → client streaming**. There's
no request/response, no permission gate, no cancel verb in the envelope
itself. Excellent for **egress to the UI**; cannot carry backend ↔ CLI
control plane (cancel, permission grant, fs callbacks) without bolt-ons.

## 6. OpenCode `/tui` — OpenAPI 3.1 [7][8]

`opencode serve` exposes OpenAPI 3.1 at `/doc` (default `:4096`). Endpoint
groups: `/global/{health,event(SSE),config}`, `/project/*`, `/session/*`
(create, fork, share, message sync/async, command), `/file/*`, `/tui/*`,
`/auth/*`, `/permission/*`. Auth via `OPENCODE_SERVER_PASSWORD`. OpenCode
**also speaks ACP**, so an ACP adapter can drive it instead of the HTTP API.

## 7. AionUI's `ProcessAcpClient` — precedent

Source: `src/process/acp/infra/ProcessAcpClient.ts` and
`docs/specs/acp-rewrite/03-architecture-design.md` [9]. Architecture:

```
AcpRuntime → ClientFactory → AcpClient (interface)
                              ├─ ProcessAcpClient   (local subprocess, all agents)
                              └─ WebSocketAcpClient (remote)

ProcessAcpClient internals:
  ChildProcess + NdjsonTransport
  + 8 KB stderr ring buffer
  + 4-path lifecycle detection (exit + close + stdout.close)
  + startup-failure watchdog
  + pending-request tracking

SessionLifecycle, PromptExecutor, PermissionResolver layered above.
```

Key insight: `AcpClient` is the abstraction; `ProcessAcpClient` is **the single
implementation that subsumes Claude/Codex/Gemini/OpenCode** because they all
speak ACP. Transport (`NdjsonTransport`) is separated from session/prompt/
permission logic. **agent-shell should mirror this layering.**

## 8. Comparison matrix

| Property | MCP | MCP Streamable HTTP | ACP | AG-UI envelope | Bespoke 5-verb |
|---|---|---|---|---|---|
| Wire format | JSON-RPC 2.0 | JSON-RPC 2.0 | JSON-RPC 2.0 | JSON events | choice |
| Transport | stdio / HTTP+SSE | single HTTP endpoint | stdio (HTTP/WS WIP) | SSE typical | anything |
| Req/resp | yes | yes | yes | **no** (one-way) | yes |
| Streaming | notifications | SSE in response | `session/update` stream | first-class | DIY |
| Lifecycle | initialize + capabilities | same | initialize + session/* | RunStarted/Finished | DIY |
| Cancel | yes | yes | `session/cancel` | no | DIY |
| Permission gating | tool annotations | tool annotations | **`session/request_permission`** | no | DIY |
| Surface size | huge | huge | medium (~15 methods) | ~22 events | tiny |
| Native framing | host → tools | host → tools | **host ↔ agent** | server → UI | DIY |
| CLI ecosystem fit | poor (role inversion required) | poor (role inversion required) | **5 priority CLIs Registry-listed; Kiro per vendor docs** | UI-side only | none |

**Native framing is the strongest single differentiator.** MCP's natural
framing models *the host calling tools*; agent-shell wants to *host the agent
and stream its work*. MCP can be bent to that shape, but ACP fits it
out-of-the-box, and the cost asymmetry (large unused surface + bespoke
lifecycle/permission encoding for MCP, vs none for ACP) makes ACP the default
choice.

## 9. Verdict

**Use ACP for backend ↔ CLI control plane; AG-UI for SSE egress to the React
frontend.**

Two protocols, each doing what it's good at, zero MCP surface to maintain.
Aligns with VK's `crates/executors/src/executors/acp/` direction (see
`area-a-cli-orchestration.md` § 5) and with AionUI's `ProcessAcpClient`
precedent.

**Recommended for agent-shell v0.1 PoC.**

Open questions for v0.2+:

- Whether to also expose agent-shell *itself* over ACP (so other shells can
  drive agent-shell as an agent). Pure optionality — no v0.1 cost.
- Whether to graduate AG-UI's `MetaEvent` (Draft) to standardised once it
  stabilises, replacing custom `usage` carriage.
- Multi-tenant session resumption — ACP `session/resume` + AG-UI
  `MessagesSnapshot` cover this together; v0.1 is single-session so it's
  deferred.

## 10. Minimum surface area sketch

```ts
// experiments/agent-shell/src/executors/types.ts
import type { AgUiEvent } from '@ag-ui/core';

export interface AgentAdapter {
  start(opts: { cwd: string; env?: Record<string, string> }): Promise<void>;
  newSession(opts: { systemPrompt?: string }): Promise<SessionId>;
  prompt(sid: SessionId, text: string): AsyncIterable<AcpUpdate>;
  cancel(sid: SessionId): Promise<void>;
  close(): Promise<void>;
}

// One translator: AcpUpdate -> AG-UI event (TextMessageContent | ToolCallStart | ...)
// Hono route GET /sse/:sid pipes translated AG-UI events to the React client.
```

Inbound: ACP. Outbound: AG-UI. The translator is ~150 LoC of pattern matching
on `session/update` payload variants. That's the entire orchestration tool.

## 11. SKIP / DEFER summary

- **SKIP** MCP for backend ↔ CLI orchestration — possible but a poor fit:
  most of MCP's surface stays unused, lifecycle and permissions need
  bespoke encoding, and ACP fits the same use case natively.
- **SKIP** MCP Streamable HTTP for the same reasons — improving the
  transport does not change the framing-cost asymmetry.
- **DEFER** exposing agent-shell *as* an MCP server (v0.2+, optional) for
  the case where another agent wants to call agent-shell tools.
- **DEFER** OpenCode HTTP API path — use ACP against OpenCode in v0.1 since
  OpenCode also speaks ACP; revisit if ACP coverage gaps appear.
- **ADOPT** AionUI's `AcpClient` / `ProcessAcpClient` layering as the
  reference architecture.

---

## Sources

[1] [Model Context Protocol — current spec (2025-11-25)](https://modelcontextprotocol.io/specification/2025-11-25)
[2] [MCP Streamable HTTP transport (2025-03-26)](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports)
[3] [Anthropic ships Claude Code remote MCP — InfoQ, June 2025](https://www.infoq.com/news/2025/06/anthropic-claude-remote-mcp/)
[4] [Agent Client Protocol — agentclientprotocol.com](https://agentclientprotocol.com/get-started/introduction)
[5] [ACP repo — agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol)
[6] [AG-UI Events — docs.ag-ui.com](https://docs.ag-ui.com/concepts/events)
[7] [OpenCode Server docs](https://opencode.ai/docs/server/)
[8] [OpenCode SDK docs](https://opencode.ai/docs/sdk/)
[9] [AionUi — iOfficeAI/AionUi](https://github.com/iOfficeAI/AionUi)
[10] [Why MCP Deprecated SSE — fka blog](https://blog.fka.dev/blog/2025-06-06-why-mcp-deprecated-sse-and-go-with-streamable-http/)
[11] [Zed ACP — zed.dev/acp](https://zed.dev/acp)
[12] [Foundation: `docs/research/area-a-cli-orchestration.md`](../../../../docs/research/area-a-cli-orchestration.md)
