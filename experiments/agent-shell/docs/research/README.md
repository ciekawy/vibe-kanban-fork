# agent-shell research extension — master index (VIB-143)

**Epic:** VIB-143 — agent-shell research extension (post-VIB-142)
**Status:** All 4 group deliverables complete + dev-review-loop sign-off
**Date:** 2026-05-10
**Sibling research:** VIB-142 (chat UI feature parity map) · VIB-52 (per-area decoupling)

---

## What this is

A 4-group, 12-document research package answering the design questions VIB-142's chat UI feature parity map surfaced but did not answer. Outputs are scoped to the agent-shell PoC under `experiments/agent-shell/`, with explicit framing of which features achieve **VK parity** (reproducing what Vibe Kanban already had, often with a leaner stack) vs which go **beyond VK** (net-new agent-shell capabilities VK never shipped).

Strategic context: the goal is a set of loosely coupled OSS components from which one can assemble a vibe-kanban-equivalent OR use individually. A separate repo will likely follow once PoC matures. Principles applied throughout: KISS, DRY, decoupling, lightness, reasonable SOLID.

---

## Map of deliverables

```
experiments/agent-shell/docs/research/
├── README.md (this file — master index)
├── group-A-chat-ui-nuances/         (VIB-144 — PR #70 ✅ reviewed)
│   ├── INDEX.md
│   ├── A1-library-gaps-addendum.md
│   ├── A2-per-turn-metadata.md
│   └── A3-rich-content-rendering.md
├── group-B-persistence-infra/       (VIB-145 — PR #68 ✅ reviewed)
│   ├── INDEX.md
│   ├── B1-settings-persistence.md
│   ├── B2-realtime-data-layer.md
│   └── B3-cross-platform-packaging.md
├── group-C-interactivity-concurrent/ (VIB-146 — PR #71 ✅ reviewed)
│   ├── INDEX.md
│   ├── C1-widgets-basic.md
│   ├── C2-widgets-advanced.md
│   └── C3-concurrent-and-a2a-multiplex.md
└── group-D-dispatch-tooling/        (VIB-147 — PR #69 ✅ reviewed)
    ├── INDEX.md
    ├── D1-autonomous-testing-harness.md
    ├── D2-lightweight-orchestration-tool.md
    └── D3-multi-executor-dispatch.md
```

| Group | Theme | Headline verdicts |
|---|---|---|
| **A — Chat UI nuances** | Library gaps, per-turn metadata, rich content | 4 of 13 assistant-ui gaps build at v0.1 (token gauge, status badge, rename dialog, slash commands); KaTeX + Mermaid (lazy, sandboxed) + session-scoped MD previews; turn-header + expandable footer with mobile tap-not-hover via one shared primitive. |
| **B — Persistence & infra** | Settings, real-time data, cross-platform | Single JSON file on disk for v0.1 settings (no SQLite); multiplexed SSE with append-only `events.log` journal + global monotonic `event_id`; PWA-first single codebase, Capacitor/Tauri deferred. |
| **C — Interactivity & concurrent** | Widgets basic + advanced + concurrent input | MCP `elicitation/create` (scope M) + host-local `ask` (scope H) for widgets, both rendered as assistant-ui Data parts; soft interrupt at turn boundary for v0.1 (tool-call boundary at v0.2 = VIB-48); A2A v1.1 adds optional `topic` field for multi-source fan-in. |
| **D — Agent dispatch & tooling** | Test harness for the dev agent, orchestration protocol, multi-executor adapter | ~50 LoC vanilla Playwright loop (ARIA + console + screenshot); **ACP** for backend↔CLI control plane + **AG-UI** for SSE egress, **MCP rejected**; `ExecutorAdapter` interface with 4 transport families, Codex bespoke first then ACP-shared collapse. |

---

## Strategic context (recap)

Re-read these before consuming the docs:

- `experiments/agent-shell/README.md` — agent-shell PoC scaffold + scope (Bun + Hono + React + Vite + assistant-ui v0.14, single CLI v0.1, JSONL session log files, no SQLite v0.1)
- `experiments/agent-shell/docs/vk-feature-map.md` — VIB-142 feature parity map (28 P0 / 33 P1 / 48 P2 / 3 SKIP across 112 features)
- `docs/research/chat-shell-deep-research-report.md` — landscape ranking foundation
- `docs/research/area-{a,d,e,f}-*.md` — VIB-52 per-area decoupling reports

---

## VK parity vs beyond-VK at a glance

The user-facing distinction the consolidation needs to make explicit. Each line says: feature → was VK present? → ships v0.1?

**Legend:** **VK** = Vibe Kanban already shipped this · **VK-Δ** = VK had it but agent-shell uses different impl · **NEW** = beyond VK

### v0.1 build list (consolidated across groups)

| # | Feature | VK status | Source | Notes |
|---|---|---|---|---|
| 1 | Chat thread + composer (assistant-ui v0.14) | **VK-Δ** | A1 §A.x, VIB-142 | VK uses TanStack Virtual + Lexical; agent-shell uses assistant-ui + react-markdown |
| 2 | Markdown rendering (`react-markdown` + `remark-gfm` + `rehype-sanitize`) | **VK-Δ** | A3 §1, A1 §B.3 | VK uses Lexical WYSIWYG; agent-shell goes lighter |
| 3 | Code block syntax highlighting (Shiki) | **VK** | A3 §3 (code), A1 | VK had `CodeHighlightPlugin`, agent-shell uses Shiki |
| 4 | Token gauge (port VK shape) | **VK** | A1 §B.1, A3 §4 | Direct port of `ContextUsageGauge.tsx` shape |
| 5 | Execution-status badge | **VK** | A1 §B.1 | `ExecutionStatus` enum + colored badge |
| 6 | Thread rename dialog | **VK** | A1 §A.4, B1 §3 | VK has `RenameSessionDialog.tsx`; no rename primitive in assistant-ui |
| 7 | Turn header (agent + model badge, always visible) | **NEW** | A2 §3 | VK does not display per-turn agent/model |
| 8 | Per-turn expandable footer (timestamp + duration + tokens + cost) | **NEW** | A2 §6 | VIB-45 is open in VK — agent-shell ships this from day one |
| 9 | Mobile tap-to-expand primitive (no hover) | **NEW** | A2 §3, A3 §4, VIB-47 | VIB-47 is open in VK; one primitive does triple duty (turn footer + gauge breakdown + general details) |
| 10 | KaTeX math rendering (`remark-math` + `rehype-katex`) | **NEW** | A3 §1 | VK does not support math |
| 11 | Mermaid (lazy-load + iframe sandbox + auto-render) | **NEW** | A3 §2 | VK does not support Mermaid |
| 12 | Markdown file previews (session-touched-file allowlist) | **NEW** | A3 §3 | VK has diffs in `ChangesPanel`, no file-preview surface in chat |
| 13 | `ContextUsageInfo.breakdown` (system/messages/tools/files/cache_read/cache_creation/reasoning) | **NEW** | A3 §4 | VK exposes single total only; agent-shell breaks down by category. Authoritative `total_tokens` preserved (matches VK executor). |
| 14 | Slash commands via `unstable_useSlashCommandAdapter` | **VK-Δ** | A1 §A.5 | VK had a workspace-nav `CommandBar`, not a composer slash menu. Agent-shell brings it into composer. |
| 15 | Settings: single `~/.agent-shell/config.json` on disk | **VK-Δ** | B1 | VK uses SQLite + various stores; agent-shell goes flat-file v0.1 (matches "no SQLite at v0.1" constraint) |
| 16 | Multiplexed SSE: append-only `events.log` journal + global monotonic `event_id` | **NEW** | B2 | VK uses scattered WS streams + JSON Patch + ElectricSQL replication. agent-shell collapses to ONE journal + ONE `/events` endpoint with topic-discriminated channels. |
| 17 | SSE framing: `event:` = topic, `id:` = global event_id, `data:` = AG-UI envelope | **NEW** | B2 | Standardized AG-UI as the egress wire format |
| 18 | PWA-first single codebase | **VK-Δ** | B3 | VK has Tauri + PWA hybrid; agent-shell ships browser tab v0.1, installable PWA v0.2, defers Capacitor/Tauri |
| 19 | MCP `elicitation/create` widget renderer (scope M) | **NEW** | C1 §1.1 | VK has `ChatApprovalCard` only; agent-shell adds general elicitation form mode |
| 20 | Host-local `ask` envelope reusing elicitation schema (scope H) | **NEW** | C1 §1.1 | Host-side onboarding pickers (CWD/executor/model) without MCP request-association rule |
| 21 | Inline widget renderers (single/multi-select/free-text/yes-no/CWD/executor/model pickers) | **VK-Δ** | C1 §6 | VK has `AskUserQuestionBanner.tsx` for some of this; agent-shell normalizes via assistant-ui Data parts |
| 22 | Recharts for simple JSON-spec charts | **NEW** | C2 | VK has no chart-rendering surface |
| 23 | Sandboxed widget slot (iframe + CSP + Trusted Types) | **NEW** | C2 | Architectural slot reserved; no widgets ship v0.1 |
| 24 | Soft interrupt at turn boundary (mid-turn user input → buffer → drain at next turn) | **NEW** | C3 §3 (Model B) | VK has `ComposerPrimitive.Queue` (post-turn); agent-shell adds mid-turn buffering with `[USER MID-TURN]` prefix on next prompt. VIB-48 ships v0.2 tool-call-boundary. |
| 25 | A2A v1.1 with optional `topic` field for multi-source fan-in | **NEW** | C3 §5 | Additive YAML extension; `topic` field + receiver-side message-log projection (latest per `from_session_id` per topic, dedup by `invocation_id`) |
| 26 | Autonomous testing harness for the agent during dev (Playwright + ARIA YAML + console + screenshot) | **NEW** | D1 | Repo has zero Playwright today (verified). For the implementing agent's self-validation loop, NOT a shipped end-user feature. |
| 27 | ACP for backend ↔ CLI control plane | **VK-Δ** | D2 | VK has bespoke executor parsers (Rust crate); agent-shell standardizes on ACP (Zed) — every priority CLI ships it |
| 28 | `ExecutorAdapter` interface (4 transport families: jsonl-stdio / http-sse / acp-stdio / pty) | **VK-Δ** | D3 | VK has executor crate with bespoke per-CLI adapters; agent-shell unifies under one interface with priority-driven roadmap |
| 29 | Codex executor adapter (bespoke JSONL for v0.1) | **VK** | D3 | VK has Codex executor; agent-shell reproduces with cleaner interface |
| 30 | Claude Code executor adapter (existing stream-json) | **VK** | D3 | Direct port |
| 31 | AG-UI as SSE egress envelope to React | **VK-Δ** | B2 + D2 | VK uses JSON Patch over WS; agent-shell adopts AG-UI events vocabulary |

**v0.1 totals:** 31 build items · **VK parity:** 5 · **VK with different impl:** 11 · **Beyond VK:** 15

---

## Key cross-cutting findings

The 4 group reviews surfaced findings that span across groups. These are the load-bearing design decisions that the implementing engineer should treat as invariants.

### 1. The topic backbone

A single conceptual "topic" routing primitive recurs across 3 layers:

| Layer | Where | Token |
|---|---|---|
| Wire (SSE → React) | B2 | SSE `event:` field = transport topic; `id:` = global `event_id`; `data:` = AG-UI envelope |
| App (A2A inter-session) | C3 §5 | A2A v1.1 YAML `topic:` field for multi-source fan-in projection |
| Backend (CLI orchestration) | D3 | `ExecutorAdapter` per-event topic routing |

**Implication:** when the implementing engineer designs the events.log journal schema (B2 §3), reuse the same `topic` token for inter-session A2A messages and CLI orchestration events. One concept, one wire-level field, three usage sites.

### 2. The mobile tap-to-expand primitive (build once, reuse 4×)

A2's tap-to-expand turn footer = A3's tap-to-reveal `ContextUsageInfo.breakdown` = VIB-47's tap-not-hover requirement = C1's elicitation widget expanded view. Build a single `<ExpandOnTap>` primitive at v0.1 and apply it everywhere. Hover-only metadata is explicitly flagged as anti-pattern (A2 §10).

### 3. v0.1 / v0.2 boundary is consistent across groups

- **v0.1:** turn-boundary draining (C3) + 4 A1 build items + react-markdown stack + KaTeX + ACP control plane + AG-UI egress + JSON file settings + browser tab
- **v0.2:** tool-call-boundary draining (C3 = VIB-48) + SQLite unified store (B1+B2) + Codex adapter promotion to shared `AcpAdapter` (D3) + virtualization (A1) + installable PWA (B3)
- **v0.3+:** Capacitor/Tauri (B3), advanced widgets (C2), MCP Apps (C2), opaque setup dashboards (C1)

The boundary is principled: v0.1 is the smallest viable agent-shell that demonstrates the value prop on a single CLI session in a single browser tab; v0.2 lifts responsiveness and durability; v0.3+ broadens platforms and surfaces.

### 4. Sandboxing — same primitive, two surfaces

A3 (Mermaid iframe-sandbox) and C2 (advanced widgets iframe + CSP + Trusted Types) use the same iframe-with-`sandbox=""`-and-CSP primitive. Build the sandbox shell once at v0.1 (for Mermaid only); reserve the C2 widget slot architecturally; advanced widget instances ship v0.2+.

### 5. Markdown stack decision is upstream of half the doc set

A1 §B.3 + A3 §1-3 all assume `react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` + `rehype-sanitize` + Shiki. **Decide this at v0.1 kickoff and don't revisit unless something breaks.** This is an explicit reversal of VK's Lexical-based WYSIWYG.

### 6. Skip-permissions in v0.1 simplifies the MVP

Approval cards (A1 §A.7), multi-mode composer (A1 §A.8), ask-question (A1 §A.8), HITL approval-gauge UX, opaque setup dashboards (C1) — all defer cleanly to v0.2 once a permission protocol is on the wire (ACP gives us this from D2).

---

## Key architectural decisions (vs VK)

| Decision | agent-shell v0.1 | VK approach | Why agent-shell differs |
|---|---|---|---|
| **Chat rendering layer** | assistant-ui v0.14 | TanStack Virtual + Lexical WYSIWYG (custom) | Library covers ~50–60% of in-scope chat surface (per VIB-142); leaner, no Lexical maintenance burden |
| **Markdown** | react-markdown + remark/rehype + Shiki | Lexical plugins (`CodeHighlightPlugin`, `ClickableCodePlugin`, etc.) | Drop the editor weight; gain math/Mermaid/sanitization for free |
| **Real-time transport** | Multiplexed SSE + AG-UI envelope | Scattered WS streams + JSON Patch + ElectricSQL | One endpoint, one journal, one event_id sequence; resume on reconnect via global `id:` |
| **Settings storage v0.1** | Single JSON file on disk | SQLite + multiple stores (per-CLI, per-workspace, per-user) | "No SQLite at v0.1" constraint; flat file with `schemaVersion` for forward-compat |
| **Cross-platform** | PWA-first single codebase | Tauri + PWA hybrid | Mobile is a topology decision (CLI lives on backend), not packaging — PWA covers the use case at PoC scale |
| **Backend ↔ CLI protocol** | ACP (Agent Client Protocol, Zed) | Bespoke per-executor parsers (executors crate) | Standardized; every priority CLI ships ACP; permission gating included |
| **SSE egress envelope** | AG-UI events (~25 event types) | JSON Patch (RFC 6902) | AG-UI is a tighter fit for streaming chat events; JSON Patch is generic but verbose |
| **Per-turn metadata UI** | Always-visible header + expandable footer | None (VIB-45 is open) | Beyond-VK enhancement |
| **Token breakdown** | Per-category (system/messages/tools/files/cache_read/...) | Single total via `ContextUsageGauge` | Beyond-VK; matches Anthropic SDK shape |
| **Mid-turn user input** | Soft interrupt at turn boundary, buffered, prefixed `[USER MID-TURN]` | Queue post-turn only | Beyond-VK responsiveness; VIB-48 lifts to tool-call-boundary at v0.2 |
| **Inter-session protocol** | A2A v1.0 (existing) → v1.1 with optional `topic` | n/a | Extends HoliCode `agent-session-protocol` SKILL additively |
| **Testing for the agent itself** | Playwright + ARIA YAML + console + screenshot self-validation loop | VK has Vitest + planned Playwright (VIB-41) | Different scope: agent-shell's harness validates the agent's UI work during dev, not chat-pipeline regression |
| **Multi-executor dispatch** | `ExecutorAdapter` interface (4 transport families) | executors crate (Rust, per-CLI) | Common interface; priority-driven roadmap; ACP collapses gemini+copilot+kiro at v0.3 |

---

## Open questions awaiting user decision

These are flagged across the 4 groups for your annotation pass before implementation issues are spawned.

1. **Markdown stack lock-in (A1 §B.3 + A3 §1-3)** — confirm we go all-in on react-markdown + KaTeX + Mermaid + Shiki, dropping Lexical entirely. **Implication:** all VK Lexical plugins (`ClickableCodePlugin`, `CodeBlockShortcutPlugin`, `ComponentInfoKeyboardPlugin`) are out; we don't port them.
2. **Approval mode v0.1 priority (VIB-142 + A1 §A.7)** — agent-shell PoC v0.1 spec runs `--dangerously-skip-permissions`. Confirm approval cards remain P2 (defer to v0.2 with permission protocol). C1 §1.1 scope-M elicitation widgets cover the data shape we'll need when approval mode lands.
3. **`ContextUsageInfo.breakdown` partial categories at v0.1 (A3 §4)** — confirm we ship the full shape but only fill `messages` + `cache_read` + `cache_creation` initially (other categories `null`). Sequencing: full shape stops VIB-45/VIB-47 from churning the type later.
4. **A2A v1.1 `topic` rollout (C3 §5)** — confirm the additive-only extension (no broker, no service, no schema migration). Receivers need YAML parser + per-session projection + SKILL doc update — documentation-only but not free.
5. **Codex-first vs Claude Code-first for v0.1 executor (D3)** — D3 roadmap puts both in v0.1 (Codex bespoke + Claude existing). Confirm both, or pick one for the absolute first PR.
6. **gh-copilot exclusion (D3)** — confirm we drop gh-copilot from the dispatch roadmap entirely (deprecated, EOL 2025-10-25). Copilot CLI proper stays.

---

## Suggested implementation roadmap

A v0.1 implementation could be staged across ~7 issues, sequenced to surface architectural risk early and maximize parallelism:

1. **Foundation:** AG-UI envelope shape + multiplexed SSE skeleton + `events.log` journal + `event_id` sequence (B2 §3) — unblocks everything downstream
2. **Backend ↔ CLI:** ACP integration + Codex bespoke adapter + `ExecutorAdapter` interface (D2 + D3 §1)
3. **Chat shell:** assistant-ui v0.14 wiring + `MessagePrimitive` rendering + `ComposerPrimitive` normal mode (VIB-142 chat thread skeleton + A1 §A.x)
4. **Markdown stack:** react-markdown + remark-gfm + remark-math + rehype-katex + rehype-sanitize + Shiki + Mermaid lazy iframe (A1 §B.3 + A3 §1-2)
5. **Per-turn UI:** turn header + expandable footer + mobile tap-to-expand primitive (A2 §3 + §6)
6. **Context usage:** `ContextUsageInfo.breakdown` shape + token gauge (A3 §4 + A1 §B.1)
7. **A2A v1.1:** add optional `topic` field to `agent-session-protocol` SKILL + receiver-side projection (C3 §5)

Settings (B1), execution-status badge (A1), thread rename (A1), slash commands (A1), elicitation widgets (C1), session-touched MD previews (A3), agent self-validation harness (D1) can fan out as parallel work after items 1-3 land.

---

## Cross-links to existing tracker issues

Research informs but does not implement:

- **VIB-41** — Playwright test harness for VK chat pipeline. D1 is a strict subset, lives upstream of VIB-41. See D1 §6.
- **VIB-45** — timestamps + duration for chat messages/turns. A2 §6 is the substrate.
- **VIB-47** — mobile context-usage tap-not-hover. A2 §3 + A3 Topic 4 mobile pattern.
- **VIB-48** — mid-turn user input injection. C3 §3 (turn boundary v0.1) + §10 (tool-call boundary v0.2).
- **VIB-52** — per-area decoupling research. All 4 groups reference area-{a,c,d,e,f}-*.md as foundation.
- **VIB-142** — chat UI feature parity map. All 4 groups reference `experiments/agent-shell/docs/vk-feature-map.md` as input.
- **VIB-143** — this epic.
- **VIB-144 / VIB-145 / VIB-146 / VIB-147** — the 4 group sub-issues delivering the docs in this index.

---

## How to read this package

**Start here if you're new:** read this README → A's INDEX → C's INDEX (the high-priority groups for chat UX) → D's INDEX (architecture decisions) → B's INDEX (infra).

**Start here if you're implementing:** v0.1 build list above → cross-cutting findings #1–6 → key architectural decisions table → suggested implementation roadmap → individual sub-area docs as needed.

**Start here if you're sizing scope:** §"v0.1 build list" + the 4 group INDEX.md `Recommended for v0.1 / Defer to v0.2+ / SKIP` sections.

---

## Methodology note

Each group dispatched 3-6 reference projects via parallel sub-agents (Task `subagent_type=Explore`). Sources spanned OSS chat shells (AionUi, LibreChat, LobeChat, NextChat, Cline, big-AGI, deep-chat, CloudCLI, Khoj), component libraries (assistant-ui v0.14, CopilotKit, Vercel AI SDK Elements), reference UIs (Cursor, Continue.dev, Claude.ai — external observation only, marked as such), API SDKs (Anthropic Python SDK), and spec/design references (Material Design 3, Apple HIG, Mermaid security, KaTeX, A2A spec, AG-UI events, ACP).

Each group ran a `dev-review-loop` with CODEX as peer reviewer (cross-executor independence). Sign-off totals: 25 findings across 4 groups, ~24 AGREE, all material defects fixed before sign-off. Group D's review caught D3 priority-order drift; Group A's review caught a `total_tokens` redefinition inconsistent with VK executor; Group B's review caught a Last-Event-ID multiplexed-SSE invalid claim and forced the `events.log` journal redesign; Group C's review forced honest accounting of the v1.1 consumer-side cost.
