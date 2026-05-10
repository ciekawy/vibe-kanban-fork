# Group D — Agent Dispatch & Tooling

> Sub-issue of VIB-143. Tracker issue: **VIB-147**. Research date: 2026-05-10.

Three deliverables on the agent-shell's own infrastructure: how the
implementing agent self-validates UI work, how the backend orchestrates spawned
agentic CLIs, and how it dispatches to multiple executor families.

## Deliverables

| Doc | Topic | Verdict (v0.1) |
|---|---|---|
| [D1 — Autonomous testing harness](./D1-autonomous-testing-harness.md) | Playwright + ARIA YAML + console + screenshot, ~50 LoC, **for the agent during dev**, NOT a shipped feature | **Adopt** |
| [D2 — Lightweight orchestration tool](./D2-lightweight-orchestration-tool.md) | MCP vs MCP Streamable HTTP vs **ACP** vs AG-UI vs bespoke 5-verb | **ACP for backend ↔ CLI; AG-UI for SSE egress; SKIP MCP (poor fit)** |
| [D3 — Multi-executor dispatch](./D3-multi-executor-dispatch.md) | Native streams (Codex JSONL, OpenCode SSE, Gemini, …) → AG-UI; adapter pattern; priority roadmap | **Codex bespoke + Claude existing for v0.1; ACP-shared for v0.3+; SKIP gh-copilot** |

## Quick links

- Foundation: **VIB-52** / [`docs/research/area-a-cli-orchestration.md`](../../../../docs/research/area-a-cli-orchestration.md)
- Cross-link: **VIB-41** (Playwright + replay regression suite for VK chat) —
  D1 is a strict subset, lives upstream of that work; see
  [D1 §6](./D1-autonomous-testing-harness.md#6-cross-link-to-vib-41) for the
  delineation.
- Parent epic: **VIB-143** (agent-shell research extension; library gaps +
  concurrent UX + dispatch tooling).

## High-level recommendation set

1. **Agent self-validation** during agent-shell development is a 50-LoC vanilla
   Playwright script returning a single JSON blob (ARIA + console + errors +
   network failures + screenshot path). Defer Playwright MCP, Storybook
   test-runner, and CDP probes to v0.2+.
2. **Orchestration tool** — adopt **ACP** (Agent Client Protocol, Zed) for the
   backend ↔ spawned-CLI control plane. ACP's native framing (host ↔ agent)
   matches agent-shell's needs out of the box, covers all 5 verbs we use,
   includes permission gating, and is the best default control-plane target
   for the priority CLIs that already support it (Claude Agent, Codex, Gemini,
   OpenCode, Copilot CLI per Registry; Kiro per its own docs) — and a
   plausible north star for the rest. AG-UI stays as the SSE wire format to
   the React frontend. AionUI's `ProcessAcpClient` is the precedent layering.
3. **Multi-executor dispatch** — one `ExecutorAdapter` interface, four
   implementation families (`jsonl-stdio`, `http-sse`, `acp-stdio`, `pty`).
   Roadmap follows the user-fixed priority order: Codex (v0.1), OpenCode
   (v0.2), Gemini + Copilot CLI via shared `AcpAdapter` (v0.3), Qwen bespoke
   JSONL (v0.4), Aider PTY (v0.5), Amp — collapse-or-split decided at
   fixture time (v0.6), Kiro `AcpAdapter` reuse (v0.7). Exclude gh-copilot
   (deprecated, EOL 2025-10-25).

## Constraints honoured

- KISS / DRY / decoupling / lightness / reasonable SOLID — every
  recommendation favours the smallest viable surface and reuses existing
  ecosystem (ACP SDK, AG-UI envelope, Playwright APIs).
- D1 explicitly cross-links VIB-41.
- D2 explicitly compares MCP feature surface vs minimum needed.
- D3 explicitly references VIB-52 / area-a as foundation.
- Each doc closes with v0.1 / v0.2+ / SKIP recommendation.
- Priority order in D3 respects user-fixed sequence
  (Codex → OpenCode → Gemini → Copilot CLI + gh-copilot → Qwen → Aider → Amp → Kiro).
