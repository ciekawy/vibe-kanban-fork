# Group A — Chat UI nuances (INDEX)

**Sub-issue:** VIB-144 (under VIB-143)
**Branch:** `vk/3fa0-vib-144-group-a` → PR target `feature/agent-shell-poc`
**Date:** 2026-05-10

This index ties together the three Group-A research deliverables. They all build on `experiments/agent-shell/docs/vk-feature-map.md` (VIB-142) and the prior research foundation in `docs/research/`.

## The three deliverables

| Doc | Topic | Anchors |
| --- | --- | --- |
| [`A1-library-gaps-addendum.md`](A1-library-gaps-addendum.md) | Per-bullet recommendations for assistant-ui v0.14 "does NOT ship" + VK quirks | 13 library gaps + 5 VK quirks |
| [`A2-per-turn-metadata.md`](A2-per-turn-metadata.md) | Time / duration / tokens / agent / model UI per turn (cross-links **VIB-45** + **VIB-47**) | turn header + expandable footer; mobile tap-not-hover |
| [`A3-rich-content-rendering.md`](A3-rich-content-rendering.md) | Math (KaTeX), Mermaid, file previews, context-usage by category | 4 topics, with state diagrams |

## Quick-reference table — what to ship in v0.1, v0.2, never

`Build` = build custom; `Adopt` = copy/adapt OSS pattern; `Accept` = leave gap, design around it; `—` = N/A.

### From A1 (library gaps + VK quirks)

| Topic | v0.1 | v0.2+ | Skip |
| --- | --- | --- | --- |
| Conversation virtualization | Accept | Build (TanStack Virtual) | – |
| Diff viewers | Accept | Adopt `@git-diff-view/react` | – |
| Token gauge | Build (port VK) | – | – |
| Execution-status badge | Build | – | – |
| Cmd+K command bar | Accept (slash-only via assistant-ui) | Build palette if needed | – |
| Resizable panels / file trees / logs / preview / git / notes | Accept | Build w/ `react-resizable-panels` if needed | terminal in chat |
| Approval / plan cards | Accept (skip-permissions) | Build (CopilotKit pattern) | – |
| Multi-mode composer | Normal only | Edit → Approval → Ask-question | – |
| Multi-executor / model picker | Single CLI | Flat picker | – |
| Mobile tabs / drawers | Responsive single-pane | Tabs+drawer (LobeChat pattern) | – |
| Workspace-persisted prefs | Accept (no workspaces) | Zustand store | – |
| Thread rename | Build (small dialog) | – | – |
| EditComposer namespace | Accept (use `MessagePrimitive.If editing`) | – | – |
| VK process-reset/fork | Skip | Reconsider only if iterative debugging is needed | likely permanent |
| VK tool aggregation | Skip | Build w/ `Unstable_PartsGrouped` | – |
| Lexical WYSIWYG | Skip | – | use react-markdown |
| Workspace-keyed expand | Skip | local component state | – |
| VK-specific entry types | Skip | introduce data parts as features land | – |

### From A2 (per-turn metadata)

| Surface | v0.1 | v0.2+ | Skip |
| --- | --- | --- | --- |
| Turn header (agent + model badge) | Build | – | – |
| Expandable footer (timestamp, duration, tokens, cost) | Build | – | – |
| Mobile parity (tap-not-hover) | Build (same chevron) | – | – |
| `<time datetime="…">` everywhere | Build | – | – |
| Inspector panel (Mastra/LangSmith style) | – | Build | – |
| Per-tool token attribution | – | Build (depends on aggregation) | – |
| Reasoning tokens (Anthropic SDK) | render `—` | Build when SDK exposes | – |
| Per-session aggregate ribbon | – | Build | – |
| Hover-only metadata | – | – | **anti-pattern** |
| Animated mid-stream cost | – | – | visual noise |

### From A3 (rich content)

| Surface | v0.1 | v0.2+ | Skip |
| --- | --- | --- | --- |
| Math: KaTeX via `remark-math` + `rehype-katex` | Build | – | MathJax (size) |
| Mermaid: lazy-load, iframe sandbox, auto-render | Build | theming + render-button option | – |
| Markdown previews (session-touched-file allowlist) | Build | arbitrary-file preview w/ stronger sandbox | unauthenticated arbitrary-disk read |
| Code: Shiki | Build | – | – |
| Image inline (allowlisted) | Build | lightbox | – |
| PDF inline | – | Build (pdf.js or backend stream) | – |
| Context gauge (port VK shape) | Build | – | – |
| `ContextUsageInfo.breakdown` (system/messages/tools/files/cache_read/cache_creation/reasoning) | Build (shape today; partial categories at first) | full category accounting | – |
| Tap-to-reveal mobile gauge | Build | – | hover-only |

## Key cross-cutting findings

1. **One mobile primitive does triple duty.** A2's tap-to-expand turn footer = A3's tap-to-reveal gauge breakdown = VIB-47's tap-not-hover requirement. Build it once; reuse three times.
2. **The markdown stack decision is upstream of half the doc.** A1 §B.3 picks `react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` + `rehype-sanitize` + Shiki. A3 Topics 1, 2, 3 all assume this stack. Decide at v0.1 kickoff and don't revisit unless something breaks.
3. **`ContextUsageInfo` should grow `breakdown` from day one.** Even if v0.1 only fills `messages` + `cache_read` + `cache_creation`, the shape stops VIB-45/VIB-47 follow-ups from churning the type later (A3 Topic 4).
4. **Assistant-ui v0.14's experimental APIs are usable for v0.2.** `Unstable_PartsGrouped` covers tool aggregation (B.2 in A1). `unstable_useSlashCommandAdapter` is enough for v0.1 slash commands (A.5 in A1).
5. **Skip-permissions in v0.1 simplifies the MVP.** Approval cards (A.7), multi-mode composer (A.8), ask-question (A.8), HITL approval-gauge UX — all defer cleanly to v0.2 once a permission protocol is on the wire.

## Cross-link to existing tracker issues

This research informs (does **not** implement) the following issues:

- **VIB-45** — timestamps + duration for chat messages/turns. Substrate: A2 §6 design recommendation.
- **VIB-47** — mobile context-usage tap-not-hover. Substrate: A2 §3 + A3 §Topic 4 mobile pattern.

## Methodology

Each sub-area dispatched 3–6 reference projects via parallel Explore sub-agents. Sources spanned:

- **OSS chat shells:** AionUi, LibreChat, LobeChat, NextChat, Cline, big-AGI, deep-chat, CloudCLI / Claude Code UI, HuggingChat, Khoj.
- **Component libraries:** assistant-ui v0.14 (verified against installed `dist/index.d.ts`), CopilotKit, Vercel AI SDK Elements.
- **Reference UIs (closed source):** Cursor, Continue.dev, GitHub Copilot Chat, Claude.ai (external observation only, marked as such).
- **API SDKs:** Anthropic Python SDK (canonical token-breakdown shape), OpenAI SDK.
- **Spec / design references:** Material Design 3, Apple HIG, Mermaid security recommendations, KaTeX docs.

Where a project's source was inaccessible (Cursor, Claude.ai), findings are marked as "external observation, not source-verified."

## Deliverable file paths

```
experiments/agent-shell/docs/research/group-A-chat-ui-nuances/
├── INDEX.md                       (this file)
├── A1-library-gaps-addendum.md
├── A2-per-turn-metadata.md
└── A3-rich-content-rendering.md
```

## Foundations (read first if you're new)

- `experiments/agent-shell/docs/vk-feature-map.md` (VIB-142) — input lists for A1.
- `docs/research/area-d-session-chat.md` — assistant-ui currency check, Path A/B/C migration.
- `docs/research/chat-shell-deep-research-report.md` — landscape ranking.
- `docs/research/chat-rendering-layer-spike.md` — file-level integration plan w/ matrix.
- `experiments/agent-shell/README.md` — agent-shell PoC scaffold + scope.
