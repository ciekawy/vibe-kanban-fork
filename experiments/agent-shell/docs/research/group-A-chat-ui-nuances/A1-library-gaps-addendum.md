# A1 — Library gaps addendum + VK quirks per-bullet

**Group:** A — Chat UI nuances
**Sub-issue:** VIB-144 (under VIB-143)
**Date:** 2026-05-10
**Audience:** agent-shell v0.1 PoC implementers

## Purpose

VIB-142's `experiments/agent-shell/docs/vk-feature-map.md` enumerated two terse lists:

1. What `@assistant-ui/react` v0.14 **does NOT ship** (13 bullets).
2. **Notable VK quirks** that assistant-ui will not naturally cover (5 bullets).

It did not yet say, per-bullet, what to *do* about each. This doc closes that gap. For every item we recommend exactly one of:

- **build custom** (with t-shirt size: XS/S/M/L)
- **adopt pattern** from a named OSS project (with file-path/URL pointer)
- **accept gap** (and the consequence)
- **hybrid** (combination of the above)

Reasoning is anchored to existing research:

- `docs/research/area-d-session-chat.md` — assistant-ui currency check (matured runtime story; v0.14 is the current ceiling for what we get for free).
- `docs/research/chat-shell-deep-research-report.md` — landscape ranking that surfaced AionUi, CopilotKit+AG-UI, LibreChat, LobeChat, Cline as the primary pattern donors.
- `docs/research/chat-rendering-layer-spike.md` — the matrix that flagged virtualization and mid-turn HITL as the two assistant-ui non-coverage items most likely to bite.

We assume the agent-shell v0.1 stack from `experiments/agent-shell/README.md`: Bun + Hono backend, AG-UI events over SSE, React + Vite frontend, `@assistant-ui/react` v0.14, Claude Code as the only CLI executor, single concurrent session, in-memory state + JSONL logs.

## Effort sizing convention

Used throughout this document and INDEX.

| Size | Person-days | Examples |
| --- | --- | --- |
| **XS** | < 1 | Single component, no new deps |
| **S** | 1–3 | One feature wiring, possibly one new dep |
| **M** | 3–8 | Multi-component or non-trivial integration |
| **L** | > 8 | New subsystem (transport rewrite, state machine) |

## A. Library gaps — one recommendation per bullet

### A.1 Conversation virtualization

- **Recommendation:** **Accept gap for v0.1; plan TanStack Virtual for v0.2 (S–M)**
- **Pattern source:** Today's VK `useConversationVirtualizer` (TanStack Virtual + always-unvirtualized 8-row tail to dodge measure-jitter mid-stream — see `chat-rendering-layer-spike.md` Phase 1.I).
- **Why:** v0.1 sessions are short demos. assistant-ui's `Viewport` auto-scroll handles up to ~500 rows without measurable jank. Premature virtualization fights `MessagePartPrimitive.InProgress` measurements and is a known time sink (see `chat-shell-deep-research-report.md` and the spike's Risk #1).
- **Note:** this recommendation follows the **later** integration spike (`docs/research/chat-rendering-layer-spike.md` Phase 5/6 + Risk #1), which corrected the earlier Path C wording in `docs/research/area-d-session-chat.md` ("Get virtualization for free"). assistant-ui's `Viewport` provides auto-scroll, **not** list virtualization — caller's job.
- **Alternative if rejected:** Build inside a custom `ThreadPrimitive.Messages` renderer. Reuse VK's tail-unvirtualized trick.

### A.2 Diff viewers / file change rendering / unified diffs

- **Recommendation:** **Accept gap for v0.1; build custom for v0.2 with `@git-diff-view/react` (M)**
- **Pattern source:** `@git-diff-view/react` (MIT, well-maintained), or the `react-diff-viewer-continued` fork. Cline's `src/core/assistant-message/diff.ts` shows a line-trimmed fallback matcher that is worth keeping in mind for whitespace-sensitive cases, but we do **not** need its match-and-apply path — the agent CLI emits the diff, we just render it.
- **Why:** v0.1 is approval-gated only, no file-edit path will run (`--dangerously-skip-permissions` will, but file edits aren't a v0.1 demo target). For v0.2, a third-party renderer is one dep + one component vs. the ~600 LOC of VK's `ChatFileEntry` + `DiffViewBody`.
- **Alternative if rejected:** Show a code-block with the raw diff. Adequate for diagnostic UX.

### A.3 Token-usage gauge / context window indicator

- **Recommendation:** **Build custom (S)** — port VK's `ContextUsageGauge.tsx` shape, extend with category breakdown (see A3-rich-content-rendering.md Topic 4)
- **Pattern source:** VK's existing `packages/ui/src/components/ContextUsageGauge.tsx` (4-tier status low/medium/high/critical at 50/75/90 %, K/M formatting). Anthropic SDK already exposes `usage.{input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens}`.
- **Why:** Single SVG component, ~140 LOC. AnythingLLM and LobeChat have similar gauges; none is shaped for an embeddable "AG-UI ActivityDelta" feed. Easier to write than to integrate.
- **Alternative if rejected:** Skip the gauge entirely; use a footer `tokens used / window` text line (no color, no animation). Acceptable for v0.1.

### A.4 Execution-status badge (running / queued / approval-pending / error)

- **Recommendation:** **Build custom (XS)**
- **Pattern source:** VK's `ToolStatusDot.tsx` (~40 LOC) and the dual-state derivation in `SessionChatBox.tsx` (`isRunning` × `pendingApproval`).
- **Why:** Trivial pure-derived component. assistant-ui exposes `useAuiState((s) => s.thread.isRunning)` so the input is one hook + one prop.
- **Alternative:** Use a `ChainOfThoughtPrimitive`-style sentinel row at the bottom of the thread (the assistant-ui idiom). Aesthetically fine; does not show queued/approval states.

### A.5 Cmd+K command bar (slash + mention popovers ARE supported)

- **Recommendation:** **Accept gap for v0.1 (no Cmd+K); use `unstable_useSlashCommandAdapter` for slash-only (XS)**
- **Pattern source:** assistant-ui v0.14 ships `unstable_useSlashCommandAdapter` + `ComposerPrimitive.Unstable_TriggerPopover{Root, Categories, Items, Item, Back}`. v0.1 has no meaningful workspace-search surface to put in a Cmd+K bar.
- **Why:** Adding `cmdk` for an empty palette is overhead. Slash commands are ~free if we name two or three (`/clear`, `/redo`, `/help`).
- **Alternative if rejected:** Pull in `cmdk` (~12 KB gzip) and ship a 3-action palette. Defer until there is real content.

### A.6 Resizable panel layouts, file trees, logs panels, preview iframes, terminals, git panels, notes editors

- **Recommendation:** **Accept gap (SKIP for v0.1; planned v0.2+ for resizable two/three-column with `react-resizable-panels`)**
- **Pattern source:** LibreChat's `ResizablePanelGroup` usage; VK's existing `react-resizable-panels` + `usePaneSize()` for persistence.
- **Why:** agent-shell v0.1 is **explicitly chat-only** (`experiments/agent-shell/README.md`). A right panel adds layout complexity with nothing to host. Mobile single-pane is fine.
- **Alternative if rejected:** Two-column from day one (left thread list, center chat). No splitter, fixed widths. ~30 LOC of CSS Grid.

### A.7 Approval cards / plan-presentation cards

- **Recommendation:** **Accept gap for v0.1 (`--dangerously-skip-permissions` is enabled). Plan a custom message-part renderer for v0.2 (M).**
- **Pattern source:** CopilotKit's `useInterrupt` flow shapes the protocol model best (`area-d-session-chat.md` Path A). VK's `ChatApprovalCard.tsx` (~45 LOC) is the visual reference. Auto-expand-on-pending is the load-bearing UX detail.
- **Why:** v0.1 spec deliberately runs without HITL. Building approval UI before there is a permission protocol on the wire is wasted work.
- **Alternative:** Render approval requests as plain text with two `<button>` elements. Functional, ugly. Acceptable bridge until v0.2.

### A.8 Multi-mode composer state machine (feedback / approval / edit / ask-question)

- **Recommendation:** **Accept gap for v0.1 (Normal mode only); plan modes one-at-a-time as protocol features land (each S–M)**
- **Pattern source:** VK's `SessionChatBox.tsx` mode-routing (~1,000 LOC) is the most complete reference. Migrate piecemeal: Edit (assistant-ui's `MessagePrimitive.If editing` + nested `ComposerPrimitive` is cleaner than VK's pattern), then Approval (paired with A.7), then Ask-question.
- **Why:** The state machine is genuinely complex; building it eagerly means modeling protocol surfaces (approval, ask-user-question) we have not designed yet.
- **Alternative:** Single mode + global modal overlay for any HITL prompt. Less elegant, fewer regressions.

### A.9 Multi-agent / multi-executor / model / reasoning-effort selectors

- **Recommendation:** **Accept gap for v0.1 (single CLI = Claude Code); plan a flat model picker for v0.2 (S)**
- **Pattern source:** VK's `ModelSelectorContainer` is too coupled to `useExecutorConfig` to lift directly. `lobe-chat`'s `ModelSwitchPanel` (`/src/features/ChatInput/ActionBar/ModelSwitch`) shows a simpler `provider → model` two-stage picker that fits a Bun shell.
- **Why:** v0.1 is single-CLI by design (README §Out of scope v0.1). Premature picker adds a settings surface to maintain.
- **Alternative if rejected:** Hardcode `claude-opus-4-7` in env config, no UI. Decide via `agent-shell.config.ts` instead.

### A.10 Mobile tab navigation / mobile drawers

- **Recommendation:** **Accept gap for v0.1 (responsive single-pane only); plan tabs+drawer for v0.2 (S)**
- **Pattern source:** LobeChat's mobile router (`src/spa/router/mobileRouter.tsx`) and CloudCLI / Claude Code UI (`https://github.com/siteboon/claudecodeui`) are the strongest references. Both use bottom-tab nav + slide-out left drawer.
- **Why:** v0.1 is desktop-first. Responsive single-pane chat works on mobile already; a tab system implies multiple panes (we don't have any).
- **Alternative:** Tailwind container queries to hide the session list under a hamburger button at < 768 px. ~20 LOC.

### A.11 Workspace-scoped persisted UI preferences

- **Recommendation:** **Accept gap for v0.1 (no workspace concept yet); plan a Zustand store for v0.2 (XS)**
- **Pattern source:** VK's `useUiPreferencesStore.ts` is the pattern. Persist to `localStorage` keyed by workspace id when workspaces exist.
- **Why:** v0.1 is single-process, single-cwd, single-session. There is no workspace identity to key prefs against.
- **Alternative:** Persist as a flat dict in `localStorage` under `agent-shell.prefs`. Trivial.

### A.12 Rename action on thread-list items

- **Recommendation:** **Build custom (XS)** — small dialog + thread-list adapter mutation
- **Pattern source:** VK's `RenameSessionDialog.tsx` (~140 LOC). Or — even simpler — inline rename via `contentEditable={true}` on the title (LobeChat does this).
- **Why:** assistant-ui v0.14 does not ship a `Rename` primitive. The dialog pattern is one of the cheapest custom additions on this list.
- **Alternative if rejected:** Allow rename only via right-click context menu → text input. Same code, different trigger.

### A.13 Dedicated `EditComposer.*` namespace

- **Recommendation:** **Accept gap; use the documented v0.14 pattern (XS — write a 30-line README note)**
- **Pattern source:** assistant-ui docs: `MessagePrimitive.If editing={true}` + nested `ComposerPrimitive` + `useEditComposer()` hook. This is the official replacement for the missing namespace.
- **Why:** "Namespace" is a code-organization concern, not a feature. The pattern works; the absent namespace is just a naming decision by the library.
- **Alternative:** Wrap the pattern in a thin `<EditComposer />` component locally and re-export from `@agent-shell/composer/EditComposer`. Cosmetic.

## B. VK quirks — keep, adapt, or skip in agent-shell

The five VK quirks are *VK*'s problems. The question for agent-shell is whether to inherit them. The general guidance: **agent-shell is a fresh PoC, so most VK quirks should be omitted until they are demanded by a real use case.**

### B.1 Process-level reset/fork model ("reset to this point" greys out downstream)

- **Recommendation:** **Skip for v0.1. Reconsider for v0.2 only if multi-turn iterative debugging is a priority.**
- **Pattern source if needed:** Cline's checkpoint model (`webview-ui/src/components/chat/UserMessage.tsx`'s "Restore both" vs "Restore chat" buttons) is cleaner than VK's grey-out approach. VK's `useResetProcess.ts` for the data flow.
- **Why:** v0.1 is a single Claude Code session in CWD. There is no concept of "the process state at message N" to roll back to — the CLI owns the state and we don't manage worktrees in v0.1.
- **Effort if pursued:** **L** (depends on a custom branching protocol; out of v0.1 scope).

### B.2 Aggregation of consecutive tool calls ("Read · 5 files" headers — layout-level)

- **Recommendation:** **Skip for v0.1. Plan for v0.2 with assistant-ui's `MessagePrimitive.Unstable_PartsGrouped` + custom header chrome (M).**
- **Pattern source:** VK's `aggregateEntries.ts` is the algorithmic reference (group by action type and by file path for diffs). assistant-ui v0.14's experimental `Unstable_PartsGrouped` / `Unstable_PartsGroupedByParentId` cover the layout half. The "Read · N files" copy is custom on top.
- **Why:** Aggregation is a polish step that requires real session traces to design well. v0.1 demos are short (single-digit tool calls); ungrouped lists are fine.
- **Alternative:** Always render flat. Acceptable noise for v0.1.

### B.3 Lexical-based WYSIWYG message rendering

- **Recommendation:** **Skip — use `react-markdown` + `remark-gfm` + Shiki for code highlight (S).**
- **Pattern source:** LobeChat's markdown stack (`react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` + Shiki — see A3-rich-content-rendering.md Topic 1). Smallest reasonable bundle.
- **Why:** VK's Lexical pipeline (`WYSIWYGEditor` + `ClickableCodePlugin` + `CodeHighlightPlugin` + `CodeBlockShortcutPlugin`) is heavyweight and tightly coupled to features (clickable code → diff panel) that agent-shell does not have. The chat-rendering-layer-spike (Risk #7) flagged this as the upstream decision that affects everything else.
- **Effort if Lexical is forced:** **L** — port + maintain ≥4 plugins.

### B.4 Persistent expand/collapse keyed per workspace (Zustand store)

- **Recommendation:** **Skip for v0.1 (no workspaces); a session-keyed flat dict is enough for v0.2 (XS).**
- **Pattern source:** VK's `useUiPreferencesStore.ts` + `usePersistedExpanded()` hook is the canonical reference if workspaces land.
- **Why:** v0.1 has neither workspaces nor multiple sessions. Per-message expand state can live in component-local React state.
- **Alternative:** `localStorage`-backed flat dict keyed by `messageId`. Five lines.

### B.5 VK-specific entry types (approval cards, plan-reveal spacers, user-answered-question entries, script placeholders)

- **Recommendation:** **Skip wholesale. Define a fresh, minimal entry-type union for agent-shell.**
- **Pattern source if needed later:** assistant-ui's "data part" convention — `{ type: 'data-agent-shell-approval', data: {...} }` rendered via a switch in a custom `AssistantMessage` component. Same shape as VK's `data-vk-tool-use` proposal in `chat-rendering-layer-spike.md` Phase 5.
- **Why:** These entry types exist because VK's product surface required them (kanban-aware orchestration, plan reveals tied to scroll headroom, etc.). agent-shell is a chat shell, not a kanban runner. Reproducing them eagerly imports VK's complexity for free.
- **Migration if features land:** add one custom data part per feature, ~30 LOC each.

## Summary table

| Bullet | Recommendation | Effort | Phase |
| --- | --- | ---: | --- |
| A.1 Virtualization | Accept gap; TanStack Virtual later | S–M | v0.2 |
| A.2 Diff viewer | Accept gap; `@git-diff-view/react` later | M | v0.2 |
| A.3 Token gauge | Build custom (port VK shape) | S | **v0.1** |
| A.4 Execution status badge | Build custom | XS | **v0.1** |
| A.5 Cmd+K command bar | Accept; slash-only via `unstable_useSlashCommandAdapter` | XS | **v0.1** (slash) / v0.2+ (palette) |
| A.6 Resizable panels / trees / etc. | Accept (skip) | – | v0.2+ |
| A.7 Approval / plan cards | Accept; CopilotKit pattern later | M | v0.2 |
| A.8 Multi-mode composer | Accept; mode-by-mode later | S–M each | v0.2+ |
| A.9 Executor / model / effort selectors | Accept; flat model picker later | S | v0.2 |
| A.10 Mobile tabs / drawers | Accept; responsive single-pane | S | v0.2 |
| A.11 Workspace-persisted prefs | Accept (no workspaces yet) | XS | v0.2 |
| A.12 Thread rename | Build custom (small dialog) | XS | **v0.1** |
| A.13 EditComposer namespace | Accept (use documented pattern) | XS | **v0.1** |
| B.1 Process-reset/fork | Skip | L | not planned |
| B.2 Tool aggregation | Skip; plan for v0.2 | M | v0.2 |
| B.3 Lexical WYSIWYG | Skip; `react-markdown` instead | S | **v0.1** |
| B.4 Workspace-keyed expand | Skip; component state is fine | XS | v0.2 |
| B.5 VK-specific entry types | Skip; define minimal union | – | as features land |

## Recommended for agent-shell v0.1 PoC

Build (≤ ~5 PD total): **A.3 token gauge**, **A.4 execution-status badge**, **A.12 thread rename**, **A.13 EditComposer pattern doc**, **A.5 (slash only)**, **B.3 react-markdown stack**.

Plus the structural decisions baked into the PoC scaffold (`experiments/agent-shell/README.md`):

- Two-column desktop layout, single-pane mobile.
- Single executor (Claude Code), `--dangerously-skip-permissions`, no HITL.
- In-memory + JSONL state, no SQLite.

## Defer to v0.2+

Approximate weight, in priority order:

1. **A.7 approval cards** (paired with backend permission protocol) — M.
2. **A.8 modes**: edit first, then approval, then ask-question — S each.
3. **A.2 diff viewer** (paired with file-edit demo) — M.
4. **A.1 virtualization** when sessions exceed ~500 rows — S–M.
5. **B.2 tool aggregation** once real session traces exist — M.
6. **A.10 mobile tabs/drawer**, **A.11 workspace prefs**, **A.9 model picker** — when the matching feature surface lands.

## SKIP

- **A.6 (right panels: file tree / logs / preview / terminal / git / notes)** — explicit non-goal of agent-shell (`experiments/agent-shell/README.md`).
- **B.1 process reset/fork** — depends on worktree management (out of v0.2 scope) and a branching protocol we have not designed.
- **B.5 VK-specific entry types** — do not import wholesale; introduce minimal data parts as concrete features land.

## Cross-references

- `experiments/agent-shell/docs/vk-feature-map.md` (VIB-142) — input lists for this addendum.
- `docs/research/area-d-session-chat.md` — assistant-ui currency, paths A/B/C.
- `docs/research/chat-rendering-layer-spike.md` — Phase 5 bridge architecture and risk register.
- `experiments/agent-shell/docs/research/group-A-chat-ui-nuances/A2-per-turn-metadata.md` — sibling deliverable.
- `experiments/agent-shell/docs/research/group-A-chat-ui-nuances/A3-rich-content-rendering.md` — sibling deliverable (token gauge category model in Topic 4).
