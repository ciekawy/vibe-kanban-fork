# Area A — CLI Orchestration: Build vs Adopt Analysis

> Research date: 2026-04-30. Sources cited inline as `[N]` and listed at the bottom.

## 1. Executive summary

- **No drop-in replacement exists today.** VK's `crates/executors/` is the most mature open multi-CLI harness for AI coding agents. AWS CAO, Cline SDK, Goose, AionUi and orchestration shells all cover *parts* of the surface, but none implement the full set: 10 adapters + normalized log entries + JSON-Patch streaming + approval gates + token/context tracking + MCP fan-out + variant profile system. [1][2][3]
- **The protocol war is converging on ACP.** Zed's Agent Client Protocol now has Rust + TypeScript SDKs, a registry, and adapters for Claude Agent, Gemini CLI, Codex, Copilot and OpenCode. ACP solves the "spawn + stdio JSON-RPC + permission requests" layer that VK currently re-solves per executor. [4][5][6]
- **AG-UI is the right *frontend* normalization target, not the executor harness.** Its 16-event schema (lifecycle / text / tool / state / reasoning) maps cleanly onto VK's `NormalizedEntry`. But AG-UI is a UI-side bridge, not a process orchestrator. [7][8]
- **Rust is justified — barely.** The win is not raw subprocess perf (Bun/Node are fine for dozens of children). It is the existing 10k LoC adapters, `MsgStore`/`tokio::process` plumbing, ACP Rust SDK, and Goose's MCP Rust impl. Rewriting in TS would discard ~6 person-months of debugged edge cases for marginal DX gain.
- **Recommended verdict: EXTRACT-AS-CRATE + adopt ACP for new adapters.** Lift `crates/executors/` into a standalone `coding-agent-harness` crate, keep VK as one consumer, and migrate Claude/Codex/Gemini/OpenCode/Copilot to ACP-backed adapters as their official ACP servers stabilize. This compounds the ecosystem instead of competing with it.

## 2. VK's current implementation (anchor)

Key files (all under `/var/tmp/vibe-kanban/worktrees/dc22-apparently-the-v/vibe-kanban/`):

| Path | Lines | Purpose |
|---|---:|---|
| `crates/executors/src/executors/mod.rs` | 423 | `CodingAgent` enum, capability matrix, MCP fan-out |
| `crates/executors/src/executors/claude.rs` | 3284 | Claude Code stream-json + plan + thinking + approvals |
| `crates/executors/src/executors/cursor.rs` | 1491 | Cursor Agent JSONL adapter |
| `crates/executors/src/executors/opencode.rs` | 822 | OpenCode HTTP server adapter |
| `crates/executors/src/executors/codex.rs` | 746 | Codex `--json` event mapper |
| `crates/executors/src/executors/{gemini,amp,copilot,droid,qwen}.rs` | 163-277 | Smaller adapters |
| `crates/executors/src/executors/acp/` | dir | Generic ACP adapter scaffolding |
| `crates/executors/src/logs/` | dir | `NormalizedEntry`, plain-text, stderr processors |
| `crates/executors/src/profile.rs` | 558 | DEFAULT/PLAN/XHIGH variant system, recently-used tracking |
| `crates/executors/src/approvals.rs` | 96 | HITL approval channel |
| `crates/executors/src/mcp_config.rs` | 413 | Per-agent MCP config schema fan-out |

Total executor crate: **~10.2k LoC Rust**. Streaming substrate is `workspace_utils::msg_store::MsgStore` (JSON-Patch over WebSocket). The `NormalizedEntry` type (logs/mod.rs lines 70-121) is VK's canonical event — it already resembles AG-UI's schema in spirit but is richer (`ToolStatus::PendingApproval`, `TokenUsageInfo`, `UserAnsweredQuestions`).

## 3. Alternatives matrix

| Project | License | Lang | Last release / commit | Supports CLIs | Library mode? | Fit |
|---|---|---|---|---|---|---|
| **AWS CAO** [1] | Apache-2.0 | Python | v2.1.1, 2026-04-28 | Kiro, Claude, Codex, Gemini, Kimi, Copilot, Q | HTTP server only, tmux-based | Process model is wrong (tmux PTY scraping, not JSONL) |
| **ACP / Zed** [4][5] | Apache-2.0 | Rust + TS | v0.12.2, 2026-04-23 | Claude Agent, Gemini, Codex, Copilot, OpenCode | Yes — `agent-client-protocol` crate + TS SDK | **Strong** — covers spawn, JSON-RPC, perms |
| **Claude Agent SDK** [9] | MIT | TS + Py | v0.2.123, 2026-04-29 | Claude only (subprocess) | Yes (npm/pip) | Only Anthropic; useful as one adapter |
| **Cline SDK** [3] | Apache-2.0 | TS (Node 20+) | active | Cline core (multi-provider via Cline) | Yes, ACP-shaped TS API | Embeds Cline; not multi-CLI |
| **Goose** [10] | Apache-2.0 | Rust | active | Its own loop + MCP extensions | Cargo workspace, not published as lib | Different model (own loop, not CLI fan-out) |
| **opencode-ai** [11] | MIT | TS | active | OpenCode's own | Headless server + `@opencode-ai/sdk` | Single agent, not orchestrator |
| **Plandex** [12] | MIT | Go | active | Own engine, multi-model | Server mode, not lib | Different scope (planning) |
| **Roo Code** [13] | Apache-2.0 | TS | active | VS Code-shimmed CLI | `@roo-code/vscode-shim` reuse | Tied to VS Code shim; not extraction-friendly |
| **Mastra** [14] | Apache-2.0 (Elastic-2.0 some) | TS | v1.x, 2026-01 | Generic agent framework | Yes, npm | Workflow framework, not CLI harness |
| **AionUi** | Apache-2.0 | TS/Electron | active | Multi-CLI desktop shell | App, not lib | UX inspiration only |
| **CLI Agent Orchestrator (stellarlinkco/myclaude)** | varies | Bash/MD | inactive | Patterns | No | Workflow templates |
| **bradAGI/awesome-cli-coding-agents** | n/a | doc | curated | Index | No | Reference catalog |
| **AG-UI protocol** [7][8] | MIT | Multi-lang SDKs (Rust, TS, Py, Go, Kotlin) | release 2026-04-21 | Frontend bridge | Yes (Rust crate exists) | UI-side, not process-side |

License analysis: every viable candidate is **MIT or Apache-2.0**. No AGPL contagion in this stack. Mastra has one Elastic-2.0 sub-package — irrelevant for adapter use.

## 4. AG-UI fit analysis

AG-UI's 16 event types [8]:

- **Lifecycle**: `RunStarted`, `RunFinished`, `RunError`, `StepStarted`, `StepFinished`
- **Text**: `TextMessageStart/Content/End/Chunk`
- **Tools**: `ToolCallStart/Args/End/Result/Chunk`
- **State**: `StateSnapshot`, `StateDelta` (JSON Patch), `MessagesSnapshot`
- **Reasoning**: `ReasoningStart/End/MessageStart/Content/End/Chunk/EncryptedValue`
- **Activity / Raw / Custom / MetaEvent**

**Mapping to VK's `NormalizedEntry`:**

| VK type | AG-UI equivalent |
|---|---|
| `UserMessage` / `AssistantMessage` | `TextMessage*` |
| `ToolUse{tool_name, action_type, status}` | `ToolCallStart` + `ToolCallArgs` + `ToolCallResult` |
| `Thinking` | `ReasoningMessage*` |
| `SystemMessage` / `ErrorMessage` | `Custom` or `RunError` |
| `TokenUsageInfo` | not standard — `MetaEvent` (Draft) or `Custom` |
| `ToolStatus::PendingApproval{approval_id}` | not standard — `Custom`; ACP has native permission requests |
| `NextAction` / `UserAnsweredQuestions` | `Custom` |
| JSON-Patch over MsgStore | `StateDelta` (also JSON Patch — direct match) |

**Verdict on AG-UI:** Excellent fit as the **wire format VK exposes to its own UI** (replace ad-hoc patch streams with AG-UI events). Poor fit as the *executor adapter contract*, because AG-UI does not model: subprocess lifecycle, exit codes, stderr, MCP config fan-out, model selection, profile variants. Use it as the public WebSocket schema; keep something ACP-shaped internally.

## 5. ACP fit analysis (most consequential finding)

ACP [4][5] is what VK should have built for itself: a JSON-RPC over stdio standard between client and agent process, covering `initialize`, `prompt`, `cancel`, `permission_request`, `session/update`, `terminal/*`, MCP fan-out, and edit-review. As of April 2026:

- **Rust SDK** (`agent-client-protocol` on crates.io) is canonical and mirrors what VK's `acp/` module is reaching for.
- **Helper crate `acpx`** already does subprocess launch + stdio wiring + registry — i.e. ~30% of VK's per-adapter glue, generically.
- **Reference agents shipping ACP**: Gemini CLI (the reference), Claude Agent (via `claude-agent-acp` adapter), Codex, Copilot, OpenCode (ACP support documented). Cursor and AMP do not yet ship ACP.

This means VK's `claude.rs` (3284 LoC) and `codex.rs` (746 LoC) could in principle become **thin shims** that delegate to ACP transports, deleting roughly 2-3k LoC of bespoke JSON parsing and replacing it with normalized capability negotiation.

## 6. Top 3 recommendations

### Recommendation A — EXTRACT-AS-CRATE: publish `coding-agent-harness`

Lift `crates/executors/`, `crates/utils/src/msg_store.rs`, `crates/executors/src/approvals.rs`, and the `NormalizedEntry` types into a standalone Rust crate. Keep VK as one consumer; let Conductor, Backlog, Nimbalyst, Antfarm and the like adopt it. This is what nobody in the ecosystem has shipped: a *language-neutral-via-FFI-or-WebSocket* harness with the full 10-adapter coverage.

Rationale: VK's `executors/` is *already* a library in everything but packaging — `lib.rs` is just `pub mod` declarations, dependencies are clean (tokio, async-trait, enum_dispatch, ts-rs), and the `CodingAgent` enum is the natural API surface. The work is mostly: cargo-publish hygiene, a stable trait at the seam, docs, and a thin C-ABI or WS server for non-Rust consumers.

### Recommendation B — Adopt ACP for new adapters; keep bespoke for stragglers

Migrate Claude, Codex, Gemini, OpenCode, Copilot to ACP-driven adapters using the `agent-client-protocol` Rust crate + `acpx`. Keep bespoke parsers for Cursor, AMP, Droid, Qwen until those vendors ship ACP. VK's existing `crates/executors/src/executors/acp/` directory is already the right scaffolding.

Rationale: ACP is converging fast (Zed + JetBrains + Anthropic + Google + GitHub all shipping). Joining the wave is cheaper than maintaining 10 bespoke JSON formats forever.

### Recommendation C — Expose AG-UI on the WebSocket boundary

Replace VK's ad-hoc `MsgStore` JSON-Patch wire format with AG-UI events on the *UI-facing* WebSocket. Internal `NormalizedEntry` stays Rust-native; a thin encoder maps it to AG-UI on the way out.

Rationale: standardizing the UI side unlocks third-party frontends (CopilotKit, AionUi, LangChain UI) consuming VK as a backend — and VK consuming external AG-UI agents through the same socket. This is the asymmetric bet: low cost, large optionality.

## 7. Strategic verdict

**EXTRACT-AS-CRATE + adopt-ACP-incrementally + AG-UI-on-egress.**

Not REWRITE-IN-TS: subprocess perf is not the bottleneck at 10s of concurrent children, and the existing 10k LoC of edge-case-debugged Rust is the asset. Rewriting discards it for ergonomics that ACP/AG-UI already deliver in any language.

Not ADOPT-EXISTING wholesale: nobody else covers all 10 CLIs with normalized streaming + approvals + MCP today. AWS CAO is closest in *scope* but uses tmux PTY scraping which is a worse substrate than JSONL/JSON-RPC.

Not KEEP as-is: maintaining 10 bespoke parsers indefinitely as upstream CLIs change formats is a treadmill BloopAI was already losing on. ACP migration retires that treadmill for the agents that join.

## 8. Effort estimate (person-weeks)

| Task | Effort |
|---|---|
| A1: Extract `coding-agent-harness` crate (decouple from `workspace_utils`, `db`, `services`) | 3-4 PW |
| A2: Stabilize public trait at the executor seam + cargo publish | 1 PW |
| A3: Optional WS/HTTP facade for non-Rust consumers | 1-2 PW |
| B1: ACP adapter for Claude (replace ~60% of `claude.rs`) | 2 PW |
| B2: ACP adapters for Codex, Gemini, OpenCode, Copilot | 3 PW |
| B3: Keep bespoke for Cursor, AMP, Droid, Qwen, ACP fallback | 0 (already done) |
| C1: AG-UI encoder on egress + schema compat tests | 1-2 PW |
| C2: Optional AG-UI ingress (consume external AG-UI agents) | 2 PW |
| **Total realistic** | **13-15 PW** for a single dev; **6-8 PW** with two devs in parallel |

Compare against status-quo: BloopAI was burning roughly 1 PW per month chasing CLI format changes across 10 agents. ACP migration buys back ~half that ongoing cost.

## 9. Risks and unknowns

- **ACP coverage of approvals/plan-mode/thinking is still maturing.** Plan-mode and Claude's `--permission-mode` map roughly onto ACP's permission requests, but XHIGH/PLAN variant nuances may need ACP extensions or stay bespoke.
- **`acpx` is young.** April 2026 release; relying on it adds a dependency surface. Mitigation: vendor what's needed.
- **AG-UI `MetaEvent` is Draft** [8]. Token usage and approval-id round-tripping land in `Custom` events until standardized.
- **Cursor and AMP show no public ACP roadmap.** Those adapters stay bespoke indefinitely; budget continued maintenance.
- **Extraction is reversible only at cost.** Once `coding-agent-harness` is published with a public API, breaking it costs goodwill. Recommend `0.x` series with explicit "API may change" for the first 2-3 releases.
- **Goose's Rust MCP impl** [10] is the de facto canonical one; if extracting, depend on `mcp-core` from Goose rather than re-rolling.
- **Performance question, honest answer:** at VK's scale (single user, dozens of children) Bun/Node would work. Rust earns its keep through (a) the existing investment, (b) ACP Rust SDK being canonical, (c) Goose ecosystem alignment, (d) the harness being a library others can FFI into. None of these are perf claims. If starting greenfield with no code, TypeScript with the ACP TS SDK + Bun would be a defensible alternative. Given VK has 10k LoC working Rust, switching is negative-EV.

---

### Sources

[1] [awslabs/cli-agent-orchestrator (CAO) — GitHub](https://github.com/awslabs/cli-agent-orchestrator) — Apache-2.0, Python, v2.1.1 2026-04-28
[2] [Introducing CLI Agent Orchestrator — AWS Open Source Blog](https://aws.amazon.com/blogs/opensource/introducing-cli-agent-orchestrator-transforming-developer-cli-tools-into-a-multi-agent-powerhouse/)
[3] [Cline SDK — docs.cline.bot](https://docs.cline.bot/cline-sdk/overview)
[4] [agentclientprotocol/agent-client-protocol — GitHub](https://github.com/agentclientprotocol/agent-client-protocol) — Apache-2.0, Rust, v0.12.2 2026-04-23
[5] [Zed — Agent Client Protocol](https://zed.dev/acp) and [The ACP Registry is Live](https://zed.dev/blog/acp-registry)
[6] [zed-industries/claude-agent-acp — GitHub](https://github.com/zed-industries/claude-agent-acp) — Apache-2.0, TS, v0.31.4 2026-04-28
[7] [ag-ui-protocol/ag-ui — GitHub](https://github.com/ag-ui-protocol/ag-ui) — MIT, multi-lang, release 2026-04-21
[8] [AG-UI Events Concept Reference](https://docs.ag-ui.com/concepts/events)
[9] [anthropics/claude-agent-sdk-typescript — GitHub](https://github.com/anthropics/claude-agent-sdk-typescript) — MIT, TS, v0.2.123 2026-04-29
[10] [block/goose — GitHub](https://github.com/block/goose) — Apache-2.0, Rust core; ships canonical Rust MCP impl
[11] [OpenCode SDK & headless server](https://opencode.ai/docs/sdk/) — MIT, TS, OpenAPI 3.1
[12] [plandex-ai/plandex — GitHub](https://github.com/plandex-ai/plandex) — MIT, Go
[13] [RooCodeInc/Roo-Code — GitHub](https://github.com/RooCodeInc/Roo-Code) — Apache-2.0, TS
[14] [mastra-ai/mastra — GitHub](https://github.com/mastra-ai/mastra) — Apache-2.0, TS
[15] [acpx crate](https://crates.io/crates/acpx) — Rust ACP subprocess launcher helper
[16] [bradAGI/awesome-cli-coding-agents](https://github.com/bradAGI/awesome-cli-coding-agents) — curated catalog of CLI agent harnesses
