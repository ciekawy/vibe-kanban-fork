# Group C — Interactivity & concurrent flows (research index)

> Research deliverables for **VIB-146** (parent epic **VIB-143** — Agent-Shell PoC). Three docs covering interactive widgets and concurrent message handling. Companion to VIB-142 (composer modes) and VIB-48 (mid-turn injection).

## Documents in this group

| # | Doc | Priority | What it answers |
|---|---|---|---|
| 1 | [C1 — In-chat widgets BASIC](./C1-widgets-basic.md) | **HIGH** | Structured user-question dialogs, onboarding pickers (CWD/executor/model), the Obsidian-dashboard pattern for opaque setup widgets. |
| 2 | [C2 — In-chat widgets ADVANCED](./C2-widgets-advanced.md) | medium | Charts, calculators, custom mini-apps, sandboxing posture (iframe + CSP + Trusted Types vs Shadow DOM vs WASM), MCP Apps protocol. |
| 3 | [C3 — Concurrent input + A2A multiplex](./C3-concurrent-and-a2a-multiplex.md) | **HIGH** | User-types-while-agent-runs interrupt models, A2A multiplex extension (additive `topic` field), actor / event-sourcing inspirations. **Includes 2 mandatory mermaid sequence diagrams.** |

## Cross-links

- **VIB-48** — mid-turn user input injection. C3 §3 + §10 inform the implementation.
- **VIB-142** — composer modes / `ComposerPrimitive.Queue` / plan-approval card. C1 §6 reuses the plan-approval card; C3 §1 distinguishes queue from interrupt.
- **VIB-143** — parent epic (Agent-Shell PoC).
- `docs/research/area-d-session-chat.md` — `useInterrupt`, AG-UI event vocabulary, assistant-ui rendering options.
- `docs/research/chat-rendering-layer-spike.md` — assistant-ui as the chosen rendering layer.
- `docs/research/chat-shell-deep-research-report.md` — UI patterns from AionUi, CloudCLI, LibreChat, NextChat.
- HoliCode `agent-session-protocol` SKILL — A2A v1.0 baseline that C3 §5–§6 extends.

## Top-line recommendations

### Recommended for agent-shell v0.1 PoC

- **Basic widgets (C1)**: ground on **MCP `elicitation/create`** form mode (Anthropic spec v2025-11-25). Render as **assistant-ui `MessagePartPrimitive.Data` parts**. Visual style donor: Vercel AI Elements `Confirmation`. Seven inline widget renderers (single/multi-select question, free-text question, yes/no confirm, CWD/executor/model pickers).
- **Advanced widgets (C2)**: ship **Recharts** for simple JSON-spec charts; reserve a single **iframe + CSP + Trusted Types** widget slot architecturally (no widgets ship in v0.1, but the slot is in place).
- **Concurrent input (C3)**: ship **Model B (soft interrupt at turn boundary)** — buffer mid-turn user input, drain at next turn boundary, prepend `[USER MID-TURN] ...` to next LLM prompt. UI shows pending banner immediately.
- **A2A multiplex (C3)**: bump `a2a_version` to `1.1`, add a single optional `topic` field to the existing YAML frontmatter. **No broker, no service, no schema migration.** Update `agent-session-protocol` SKILL with one paragraph + a "fan-in by topic" example.

### Defer to v0.2+

- Opaque setup dashboard / credential capture widgets (security hardening required) — C1.
- MCP Apps integration, Vega-Lite charting, calculators, WASM-sandboxed code execution — C2.
- Tool-call-boundary mid-turn injection (the responsiveness lift; aligns with VIB-48 implementation) — C3.
- A2A `correlation_group`, `ack_for`, append-only topic-indexed event projection — C3.

### Skip

- deep-chat custom buttons (UI-centric, wrong directionality) — C1.
- AionUi ACP / multi-agent permission-card protocol (over-scoped for single-agent v0.1) — C1.
- Mastra Studio inspector UI as a widget pattern donor (out of scope) — C2.
- Shadow DOM as untrusted-source isolation (script isolation missing) — C2.
- Hard-cancel-only interrupt UX (Model A — feels broken) — C3.

## Methodology

Each doc was produced from parallel sub-agent recon across 6 tracks (Claude artifacts / MCP elicitation / Codex tool calling / AG-UI; AionUi / Vercel AI Elements / assistant-ui / Claude Code; Obsidian dashboard / VS Code analogues; charts / sandboxing / MCP Apps / Mastra / WASM; Cursor / Cline / Open Interpreter / LangGraph / CopilotKit; A2A protocol / actors / statecharts / event-sourcing). Sources cited inline in each doc. Currency check: May 2026.

## Status

- All 4 deliverables present (this INDEX + C1 + C2 + C3).
- C3 includes 2 mermaid sequence diagrams (interrupt/incorporate flow, multi-source A2A delivery).
- C3 proposes a concrete additive A2A YAML extension that preserves backward compatibility.
- Each doc closes with a v0.1 / v0.2+ / SKIP recommendation block.
