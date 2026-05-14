# VK chat UI ↔ agent-shell feature parity map

**Spike:** VIB-142
**Status:** Draft (awaiting user priority annotations)
**Branch:** `feature/agent-shell-poc`
**Date:** 2026-05-10

## Purpose

Vibe Kanban's chat/session UI is the reference implementation we are mirroring (selectively) in `experiments/agent-shell` — a fresh, minimal chat surface for AI coding CLIs. This doc enumerates every distinct VK chat-UI feature, maps it to a concrete `@assistant-ui/react` v0.14.0 primitive (or flags it as custom-required), and assigns a tentative priority for the agent-shell rewrite.

Goal: avoid reinventing what the library already ships, and be deliberate about what we deliberately skip.

## Library stack

- **Frontend framework:** React + Vite
- **Chat primitives:** `@assistant-ui/react` v0.14.0 (only — no CopilotKit, no `@ag-ui` package)
- **Underlying:** Radix UI primitives + Zustand + assistant-stream
- **Backend protocol:** AG-UI events over SSE (Bun + Hono backend)
- **Constraint:** agent-shell v0.1 is a chat UI, **not** an IDE. Panels (file tree, git, terminal, preview) are mostly out of scope.

Available `@assistant-ui/react` surface relevant to this map (verified against the installed v0.14.0 package — `dist/index.d.ts` and `dist/primitives/*.d.ts`):

| Surface | What it gives us |
| --- | --- |
| `AssistantRuntimeProvider`, `useExternalStoreRuntime`, `useCloudThreadListRuntime` | Runtime + thread state plumbing |
| `ThreadPrimitive.{Root, Viewport, ViewportFooter, Empty, Messages, MessageByIndex, ScrollToBottom, If, Suggestions, Suggestion, SuggestionByIndex}` | Thread shell + viewport + suggestion list |
| `useThreadViewportAutoScroll()`, `useThreadViewport`, `useThreadViewportStore` | Managed auto-scroll + viewport state hooks |
| `MessagePrimitive.{Root, Parts, PartByIndex, Content, If, Attachments, AttachmentByIndex, Quote, Error, GroupedParts, Unstable_PartsGrouped, Unstable_PartsGroupedByParentId}` | Per-message structure (incl. experimental grouped-parts for tool aggregation) |
| `MessagePartPrimitive.{Text, Image, InProgress, Messages}` | Standard part renderers (`InProgress` for streaming, `Messages` for nested sub-agent threads) |
| Tool-call rendering: `makeAssistantToolUI()`, `useAssistantToolUI`, `useToolArgsStatus` | Per-tool custom renderer registration |
| `ChainOfThoughtPrimitive` | Collapsible reasoning/thinking |
| `BranchPickerPrimitive` | Per-message branching |
| `ActionBarPrimitive`, `ActionBarMorePrimitive` | Copy / edit / retry / delete toolbar |
| `ComposerPrimitive.{Root, Input, Send, Cancel, Attachments, AttachmentByIndex, AddAttachment, AttachmentDropzone, If, Quote, QuoteText, QuoteDismiss, Queue, Dictate, StopDictation, DictationTranscript, Unstable_TriggerPopover{*}}` | Managed composer (incl. `AttachmentDropzone` for drag-drop, `Queue` for queue-while-running, `Unstable_TriggerPopover*` for slash/mention popovers) |
| `SuggestionPrimitive.{Title, Description, Trigger}` | Per-suggestion sub-elements (the list iterator is `ThreadPrimitive.Suggestions`) |
| `ThreadListPrimitive.{Root, New, Items, ItemByIndex, LoadMore}` | Session/thread list container |
| `ThreadListItemPrimitive.{Root, Trigger, Title, Archive, Unarchive, Delete}` | Per-thread item actions (note: **no rename primitive** in v0.14) |
| `ThreadListItemMorePrimitive.{Root, Trigger, Content, Item, Separator}` | Per-thread "more" menu |
| `unstable_useSlashCommandAdapter`, `unstable_useMentionAdapter` | Slash-command + mention adapters |
| `useAui`, `AuiProvider`, `useAuiState`, `useAuiEvent`, `AuiIf` | Newer (v0.14+) state-store API; coexists with legacy-runtime hooks |
| `useThreadRuntime`, `useThread`, `useAssistantRuntime`, `useThreadList`, `useMessageRuntime`, `useMessage`, `useEditComposer`, `useComposerRuntime`, `useComposer`, `useMessagePartReasoning`, `useMessagePartText`, `useThreadComposer` | Legacy-runtime hooks (still exported, still functional) |

What `@assistant-ui/react` does **not** ship (keep this list in mind when scanning the priorities):

- Conversation virtualization (TanStack Virtual or otherwise — caller's job)
- Diff viewers / file change rendering / unified diffs
- Token-usage gauges / context window indicators
- Execution-status badges (running / queued / approval-pending / error) — but `useAuiState((s) => s.thread.isRunning)` exposes the state
- Cmd+K command bars (note: slash-command / mention popovers ARE supported via `unstable_useSlashCommandAdapter` + `ComposerPrimitive.Unstable_TriggerPopover*`)
- Resizable panel layouts, file trees, logs panels, preview iframes, terminals, git panels, notes editors
- Approval cards / plan-presentation cards
- Multi-mode composer state machine (feedback / approval / edit / ask-question — `ComposerPrimitive` is mode-agnostic)
- Multi-agent / multi-executor / model / reasoning-effort selectors
- Mobile tab navigation / mobile drawers
- Workspace-scoped persisted UI preferences
- Rename action on thread list items (no `Rename` primitive — must be a custom dialog + adapter mutation)
- A dedicated `EditComposer.*` namespace (the edit composer is the same `ComposerPrimitive`, conditionally rendered via `MessagePrimitive.If` `editing` predicate)

## Methodology

Four parallel research dispatches walked the VK chat surface, one section each:

- **Section 1 — Conversation rendering, messages, tool calls, thinking** (`packages/web-core/src/features/workspace-chat/ui/DisplayConversationEntry.tsx` and the `Chat*` components in `packages/ui/src/components/`)
- **Section 2 — Composer + agent controls** (`SessionChatBox.tsx`, `SessionChatBoxContainer.tsx`, model/executor/reasoning selectors)
- **Section 3 — Session management, run navigation, context usage, status** (`ContextUsageGauge.tsx`, `ConversationListContainer.tsx`, virtual scroll, status badges)
- **Section 4 — Panels, layout, mobile, extras** (`packages/web-core/src/pages/workspaces/`, `ChangesPanel.tsx`, `CommandBar.tsx`, mobile drawer, etc.)

Priority key:

- **P0** — critical for agent-shell v0.1 MVP
- **P1** — important next-step, ship soon after MVP
- **P2** — nice-to-have, defer
- **SKIP** — explicitly out of scope (or VK-internal that doesn't translate)

Priorities here are an opinionated starting point; the user will annotate the table with final guidance.

## Quick wins — library replaces custom code

Features where switching to a `@assistant-ui/react` primitive saves significant custom code, with no quality regression:

| # | Replace with | Removes / replaces | Notes |
| --- | --- | --- | --- |
| 1 | `ComposerPrimitive.{Root, Input, Send, Cancel}` | VK's `SessionChatBox.tsx` (~906 lines) — at least the input + send + stop wiring (~150 lines of state machine for `canSend`, disabled states, stop while running) | Only covers the **normal** mode cleanly. Approval / feedback / ask-question modes still need custom wrappers. |
| 2 | `useThreadViewportAutoScroll()` | Custom scroll-to-bottom + at-bottom detection in `ConversationListContainer.tsx` | VK's interaction-anchor-correction (rAF-throttled, 250ms deadline) is more sophisticated and won't be covered — but the basic auto-stick is one hook call. |
| 3 | `ChainOfThoughtPrimitive` | `ChatThinkingMessage.tsx` (~35 lines) + `ChatCollapsedThinking.tsx` (~90 lines) + the persisted-expand state plumbing | Native collapse/expand + streaming reasoning out of the box. |
| 4 | `MessagePrimitive.{Root, Parts}` + `Text` part | `ChatUserMessage.tsx` + `ChatAssistantMessage.tsx` boilerplate | Keep VK's markdown renderer (Lexical-based) inside a custom `Text` part override; drop the message-shell glue. |
| 5 | `ActionBarPrimitive` | Per-message edit / copy / retry buttons currently stitched manually onto user messages | VK's "reset to this point" (process-level fork) is **not** covered — keep that as a custom action. |
| 6 | `ThreadListPrimitive.{Root, New, Items, ItemByIndex}` + `ThreadListItemPrimitive.{Root, Trigger, Title, Archive, Delete}` | Session selector dropdown in `SessionChatBox.tsx:798-862` | Cleaner separation of session list from composer; gives us archive/delete for free. **Rename is NOT a primitive** in v0.14 — keep VK's `RenameSessionDialog.tsx` pattern (custom dialog + thread-list adapter mutation). |
| 7 | `ThreadPrimitive.{Suggestions, Suggestion}` (list) + `SuggestionPrimitive.{Title, Description, Trigger}` (per-suggestion) | Nothing in VK today — but a P1 feature for agent-shell at zero custom code cost | Free win: suggested follow-up prompts after assistant responses. No `useSuggestions` hook — the iteration happens via `ThreadPrimitive.Suggestions`. |
| 8 | `MessagePrimitive.If` `editing` predicate + nested `ComposerPrimitive` | Edit-mode pre-fill plumbing in `SessionChatBoxContainer.tsx:651-685` | Pattern: render the same `ComposerPrimitive` inside `MessagePrimitive.If editing={true}`. **No `EditComposer.*` namespace** — use `useEditComposer()` hook for state if needed. |

**Net estimate:** adopting these primitives reduces the chat-surface custom code by roughly **50–60%** for the in-scope features (mostly composer + thread shell + per-message actions). The rest of the surface (status badges, gauges, virtualization, panels) remains custom.

---

## Section 1 — Conversation rendering, messages, tool calls, thinking

| Feature | VK implementation | assistant-ui/react mapping | Priority | Notes |
| --- | --- | --- | --- | --- |
| User message rendering | `ChatUserMessage.tsx:24-86`, wrapped in `ChatEntryContainer variant="user"` | `MessagePrimitive.{Root, Parts}` + `Text` part | P0 | Trivial mapping. |
| User message attachments | Embedded as markdown content (no dedicated attachment model in entry) | `MessagePrimitive.Attachments` (dedicated model) | P0 | Library forces a cleaner separation than VK's "attachments-as-markdown" pattern. |
| User message edit affordance | `ChatUserMessage` header button → opens WYSIWYG editor (`onEdit`) | `ActionBarPrimitive` edit + `MessagePrimitive.If editing={true}` rendering nested `ComposerPrimitive` (no `EditComposer.*` namespace; use `useEditComposer()` for state) | P0 | Pattern differs slightly (message-level vs. composer-level) but coverage is good. |
| User message reset/retry (process fork) | `onReset` callback, rewinds execution + greys out downstream (`isGreyed`) | Custom required (assistant-ui has retry but not process-level reset) | P1 | Add as a custom action. The "grey-out downstream" UX is VK-specific and probably skip for v0.1. |
| User message copy | Not exposed in VK header; would be via action bar | `ActionBarPrimitive` copy | P0 | Free win. |
| Assistant message rendering | `ChatAssistantMessage.tsx:14-20` → markdown render | `MessagePrimitive.{Root, Parts}` + `Text` part | P0 | Library handles streaming text natively. |
| Markdown rendering (links, tables, lists) | `WYSIWYGEditor` (Lexical-based, read-only mode) inside entries | Custom `Text` part renderer (port the WYSIWYGEditor or replace with `react-markdown` + remark/rehype) | P0 | Primary content surface. Decide early: keep Lexical or move to lighter markdown lib. |
| Code block rendering | Lexical `CodeHighlightPlugin` + `CodeBlockShortcutPlugin` | Custom inside `Text` part renderer | P0 | Need syntax highlighting + copy button. Suggest Shiki or Prism in agent-shell. |
| Math / LaTeX | Not visible in scope; would be Lexical plugin | Custom inside `Text` part renderer | P2 | Defer. |
| Mermaid diagrams | Not visible in scope | Custom inside `Text` part renderer | P2 | Defer. |
| System message rendering | `ChatSystemMessage.tsx:11-37` (icon + truncatable text) | Custom `MessagePrimitive.Root` wrapper (no built-in system-message variant) | P1 | Simple wrapper. |
| Error message rendering | `ChatErrorMessage.tsx:11-37` (warning icon + text) | `MessagePrimitive.Error` (built-in error part) + `ErrorPrimitive` for finer control; OR custom `MessagePrimitive.Root` wrapper | P0 | Errors are common; ship in MVP. v0.14 has a built-in error primitive — try that first before building a custom variant. |
| Streaming text indicator | `LoadingEntry()` in `DisplayConversationEntry.tsx:849-860` (pulsing skeleton) | `MessagePartPrimitive.InProgress` (built-in) + `useMessage()` for streaming state + custom skeleton/cursor | P0 | `InProgress` part renderer signals "still streaming" without custom state-watching. |
| Tool call: collapsed one-liner | `ChatToolSummary.tsx:24-99` (icon + status dot + text + conditional expand) | Custom `ToolUI` per tool name via `makeAssistantToolUI()` | P0 | Library treats each tool individually; build a shared `ToolSummary` component reused across `makeAssistantToolUI` registrations. |
| Tool call: aggregated/grouped ("Read · 5 files") | `ChatAggregatedToolEntries.tsx:28-157` (groups consecutive same-kind tools) | **Partial — experimental:** `MessagePrimitive.Unstable_PartsGrouped` / `Unstable_PartsGroupedByParentId` provide layout-level grouping primitives. VK-style "Read · 5 files" header still custom on top of those. | P1 | Tradeoff: adopt unstable APIs for faster delivery vs. keep a fully custom grouping layer for stability. One of VK's signature UX wins regardless. |
| Tool call: status indicator (success / error / pending / denied) | `ToolStatusDot.tsx:12-39` (color-coded + pulsing) | Custom inside `ToolUI`; library exposes `useToolArgsStatus()` hook | P0 | Status semantics are app-specific; pattern is straightforward. |
| Tool call: expand to logs / output | `onViewContent` callback opens logs panel (`DisplayConversationEntry.tsx:929-931`) | Custom button inside `ToolUI` (logs panel is out of scope for v0.1) | P1 | Inline expand to view raw output is enough for MVP; full logs panel deferred. |
| Tool call: approval card variant | `ChatApprovalCard.tsx:23-45` for `pending_approval` status | Custom `ToolUI` override OR custom `MessagePrimitive.Root` variant | P1 | Approval is core to agent-shell's value prop — but the v0.1 spec runs `--dangerously-skip-permissions`. Defer the UI; design the data model. |
| Diff/file entry rendering (unified diff) | `ChatFileEntry.tsx:48-200+` + `DiffViewBody` (Pierre diff parser) | Custom required (no diff component in assistant-ui) | P1 | Decision: port VK's diff viewer or pull in `react-diff-viewer-continued` / `@git-diff-view/react`. |
| Aggregated diff entries (multi-edit on same file) | `ChatAggregatedDiffEntries.tsx:111-155+` | Same partial coverage via `MessagePrimitive.Unstable_PartsGrouped` (experimental) + custom diff-aggregation layout | P1 | Same comment as aggregated tool entries — partial library support, custom chrome on top. |
| Thinking/reasoning streaming inline | `ChatThinkingMessage.tsx:18-35` | `ChainOfThoughtPrimitive` (high-level UX) or a custom `Reasoning` component (using `useMessagePartReasoning()`) registered via `MessagePrimitive.Parts` `components.Reasoning` (lower-level) | P1 | Reasoning is a message-part type, not a `MessagePrimitive.*` primitive. Render it through `MessagePrimitive.Parts`'s components map. |
| Thinking collapsed (previous turns) | `ChatCollapsedThinking.tsx:33-90` | `ChainOfThoughtPrimitive` (native collapsed mode) | P1 | Direct primitive match. |
| Thinking visibility toggle (global) | Click-to-expand per-group; persisted via `useUiPreferencesStore` | Native collapse/expand on `ChainOfThoughtPrimitive`; persistence is custom | P2 | Library handles per-instance state; per-workspace persistence is custom. |
| Citations / source references | Not heavily used in VK chat; some surfacing in tool outputs | `Source` part renderer | P2 | Library has it for free; cheap to wire. |
| Todo list entry | `ChatTodoList.tsx:28-70` (checklist with status icons) | Custom `MessagePrimitive` part or custom `ToolUI` override | P1 | Common Claude Code surface; ship early. |
| Subagent entry | `ChatSubagentEntry.tsx:40-100+` (CPU icon + nested task result) | Custom `ToolUI` override + `MessagePartPrimitive.Messages` for the nested conversation rendering | P2 | Library partially solves the nested-thread rendering — only the header/status/CPU-icon chrome is custom. Lowers effort estimate vs. "invent nested thread rendering from scratch". |
| Script entry | `ChatScriptEntry.tsx:17-99` (terminal icon + exit code + fix button) | Custom `ToolUI` override | P2 | Defer. |
| Script placeholder | `ChatScriptPlaceholder.tsx:13-56` (configure-prompt for unconfigured scripts) | Custom; not chat-message-shaped | SKIP | VK-config-specific; not relevant to agent-shell. |
| Empty state | `ChatEmptyState.tsx:11-30` | `ThreadPrimitive.Empty` + custom inner content | P0 | Direct primitive match. |
| Per-message action bar (copy / edit / retry / branch) | Header buttons on user messages; no full action bar elsewhere in VK | `ActionBarPrimitive` (handles copy / edit / retry / delete; branching via `BranchPickerPrimitive`) | P1 | Free upgrade — VK doesn't even ship this consistently. |
| Message branching UI | Not exposed in VK | `BranchPickerPrimitive` | P2 | Library gives it for free; expose only if agent-shell adds branching. |
| User feedback / denied-tool message | `UserFeedbackEntry` in `DisplayConversationEntry.tsx:764-796` | Custom `MessagePrimitive.Root` variant | P2 | VK-specific UX; reproduce only if approval flow lands. |
| Answered-questions entry | `UserAnsweredQuestionsEntry` in `DisplayConversationEntry.tsx:801-844` | Custom `MessagePrimitive.Root` variant | P2 | Tied to ask-question composer mode. Defer with that. |
| Persisted expand-state per workspace | `usePersistedExpanded` hook backed by `useUiPreferencesStore` | Custom (library has no opinionated persistence) | P2 | Useful but defer. |
| Conversation virtualization | `useConversationVirtualizer` (TanStack Virtual, dual head/tail virtualization) | Custom required — assistant-ui leaves virtualization to caller | P1 | Performance matters once sessions get long; agent-shell can start without and add later. |

### Notable VK quirks (assistant-ui won't naturally cover)

1. **Process-level reset/fork model.** VK's "reset to this point" greys out downstream messages and rewinds the executor. assistant-ui has retry, not process reset. Custom hook + custom action.
2. **Aggregation of consecutive tool calls.** "Read · 5 files" / "Edit · 1 file" headers are layout-level operations on the message list. v0.14 ships *experimental* `MessagePrimitive.Unstable_PartsGrouped` / `Unstable_PartsGroupedByParentId` that handle the grouping layer; the header chrome and "Read · N" copy still need custom code on top.
3. **Lexical-based WYSIWYG message rendering.** VK uses a read-only Lexical instance (with plugins like `ClickableCodePlugin`) instead of a markdown renderer. agent-shell should decide early whether to keep that or move to a lighter `react-markdown` pipeline.
4. **Persistent expand/collapse keyed per workspace.** `useUiPreferencesStore` is a Zustand store with workspace-scoped keys. Library doesn't have an opinion; reuse or simplify.
5. **VK-specific entry types.** Approval cards, plan-reveal spacers, user-answered-question entries, script placeholders — all are non-standard "messages" that need custom variants.

---

## Section 2 — Composer + agent controls

| Feature | VK implementation | assistant-ui/react mapping | Priority | Notes |
| --- | --- | --- | --- | --- |
| Plain text input (multi-line auto-grow) | `AutoExpandingTextarea.tsx:1-84` + `WYSIWYGEditor` wrapper in `SessionChatBox.tsx:887-904` | `ComposerPrimitive.Input` | P0 | Direct primitive match. VK's `maxRows=10` + `disableInternalScroll` map cleanly. |
| Send button (managed disabled states) | `SessionChatBox.tsx:494-502`; complex `canSend` computed across multiple modes | `ComposerPrimitive.Send` | P0 | Auto-disabled on idle/empty/streaming. Mode-specific disable logic stays custom. |
| Stop / cancel during streaming | `SessionChatBox.tsx:513-528` (separate stop button visible only when running) | `ComposerPrimitive.Cancel` | P0 | Auto-shown during streaming; passes our `stopExecution` callback. |
| Queue message while running | `useSessionQueueInteraction` hook + `SessionChatBox.tsx:514-528` (queue button when running, cancel-queue when queued) | `ComposerPrimitive.Queue` + `QueueItemPrimitive` (built-in queue support) — wrap with custom UI for queue/cancel-queue buttons + banner | P1 | Library has a native queue concept (verified `dist/primitives/composer.d.ts:14`). Custom chrome on top is small. |
| File attachment / drag-drop | `SessionChatBox.tsx:868-890` + `useSessionAttachments` hook + `react-dropzone` (`SessionChatBoxContainer.tsx:644`) | `ComposerPrimitive.AttachmentDropzone` (built-in drag-drop) + `ComposerPrimitive.{Attachments, AttachmentByIndex, AddAttachment}` | P1 | v0.14 ships a dedicated dropzone primitive — no need for `react-dropzone`. Verify behavior matches VK. |
| Slash commands (`/...` autocomplete) | Not currently wired to message composition (VK's `CommandBar.tsx` is a workspace-nav popover, not a composer slash menu) | `unstable_useSlashCommandAdapter` + `ComposerPrimitive.Unstable_TriggerPopover{Root, Categories, Items, Item, Back}` (experimental but native) | P2 | Library covers slash-style triggers natively. Only ship if we add a meaningful command surface (e.g., `/redo`, `/rollback`). |
| Edit message → composer pre-filled | `SessionChatBoxContainer.tsx:651-685` (`handleSubmitEdit`, `handleCancelEdit`, `useMessageEditContext`) | `MessagePrimitive.If editing={true}` + nested `ComposerPrimitive` + `useEditComposer()` hook (message-level edit, no `EditComposer.*` namespace) | P1 | Library's pattern is cleaner; involves rewriting some VK glue. |
| Reset/restart from a message | `useMessageEditRetry` hook + branchStatus conflict detection | Custom required | P2 | VK-specific. Same as the section-1 process-fork note. |
| Composer mode: feedback (submit feedback on plan) | `SessionChatBox.tsx:372-397` (FeedbackMode) | Custom wrapper over `ComposerPrimitive` | P2 | Mode = different submit label + clear-on-success. |
| Composer mode: edit (retry message with new text) | `SessionChatBox.tsx:400-416` (EditMode) | `MessagePrimitive.If editing` + nested `ComposerPrimitive` + `useEditComposer()` hook (message-level edit, not composer-level) | P1 | Different layering than VK; library's pattern is preferable. |
| Composer mode: approval (approve/request-changes + optional feedback) | `SessionChatBox.tsx:418-456` (ApprovalMode) | Custom `<ApprovalComposer>` wrapper; conditional buttons + Cmd+Enter override | P2 | v0.1 runs `--dangerously-skip-permissions`, so this is v0.2+. |
| Composer mode: ask-question (multi-step Q&A) | `SessionChatBox.tsx:458-491` + `AskUserQuestionBanner.tsx:1-300+` | Custom required (port full state machine: currentIndex, multi/single-select, custom-text fallback) | P2 | High-effort; defer to v0.2. |
| Executor selector (Claude Code / Codex / Gemini / etc.) | `SessionChatBox.tsx:668-692` (ToolbarDropdown) + `CreateChatBox.tsx:163-176` | Custom required (no library executor picker) | P2 | v0.1 is single-CLI (Claude Code only). v0.2 surface. |
| Model selector (per executor) | `ModelSelectorContainer.tsx` + `ModelSelectorPopover.tsx` (provider→model→reasoning, recency tracking) | Custom required | P1 | Even single-executor agent-shell benefits from a model picker; can start as a flat list. |
| Effort / reasoning level selector | Reasoning sub-dropdown inside `ModelSelectorContainer.tsx:21,24,41` | Custom required | P2 | Tied to model selector; ship together if at all. |
| Settings dialog from composer | `SessionChatBoxContainer.tsx:443` (`handleCustomise()` opens global settings) | Custom required (no dialog primitive in library) | P2 | App-level dialog; defer. |
| Focus management / keyboard shortcuts (Cmd+Enter) | `SessionChatBox.tsx:305-330` (`handleCmdEnter`); mode-specific behavior; `sendShortcut` config | `ComposerPrimitive.Input` accepts `onKeyDown`; mode-specific logic is custom | P0 | Cmd+Enter to submit is MVP. Mode-specific overrides ship later with their modes. |
| Composer status indicators (running / queued / error / awaiting-approval) | `SessionChatBox.tsx:286-290` (running animation) + multi-banner system at lines 569-628 | `useAuiState((s) => s.thread.isRunning)` (current API) or `useThreadRuntime().isRunning` (legacy, still exported) + custom banner UI | P1 | Library exposes state via two paths; rendering is custom. |
| Composer disabled states (no session, error, processing) | `SessionChatBox.tsx:271-278` (`isDisabled` derived from status + mode flags) | `ComposerPrimitive.Input` accepts `disabled`; managed buttons auto-disable | P0 | Library handles most of this. |
| Submit gating (require approval first) | Approval mode prevents normal send | Custom wrapper | P2 | Defer with approval mode. |
| Attachment chips / context bar | `ContextBar.tsx:1-150+` is a separate floating toolbar (not embedded in composer); attachments go into markdown content | Custom required | P2 | VK's pattern is unusual; agent-shell can ship simpler attachment chips inline. |
| Approval card embedded in composer flow | `ChatApprovalCard.tsx` renders inline in thread; approve/request-changes buttons are in composer footer (`SessionChatBox.tsx:1053-1064`) | Custom — buttons live in composer wrapper, card lives in message stream | P2 | Two-surface design; ship with approval mode. |
| Review-comments banner | `SessionChatBox.tsx:165, 574-595` (review markdown injected into prompt) | Custom required | P2 | Defer; ship if/when PR review integration lands. |
| In-progress TODO tracking in composer header | `SessionChatBox.tsx:696-700` (`inProgressTodo` shows current step) | Custom required | P2 | Cosmetic; defer. |
| Token usage gauge (in composer area) | `SessionChatBox.tsx:30, 796` references `ContextUsageGauge` | Custom required (see section 3) | P1 | Mapped in section 3. |
| Session switching dropdown (header) | `SessionChatBox.tsx:798-862` | Replace with `ThreadListPrimitive` sidebar (see section 3) | P0 | Don't reproduce VK's header-dropdown pattern; use the proper sidebar. |

### Migration effort assessment (composer modes)

| Mode | Library coverage | Effort | Notes |
| --- | --- | --- | --- |
| Normal (send + stop) | ~95% via `ComposerPrimitive` | Minimal | Direct mapping. |
| Queue-while-running | ~50% via `ComposerPrimitive.Queue` + `QueueItemPrimitive` | Moderate | Native queue concept exists; banner UI + cancel-queue button still custom chrome. Optional for v0.1; consider deferring. |
| Feedback | ~20% | Moderate | Different submit label + mode-aware styling. |
| Edit (retry with new text) | ~30% | Moderate, but library's pattern is cleaner than VK's | Migrate to message-level edit (`MessagePrimitive.If editing` + nested `ComposerPrimitive`). |
| Approval (approve/request-changes + optional feedback) | ~10% | High | Multi-button conditional layout + timeout + Cmd+Enter override. |
| Ask-question (multi-step Q&A) | ~5% | Very high | Port banner state machine; biggest effort in this section. |

For agent-shell v0.1, recommend: **Normal mode only**, with the `ComposerPrimitive`-native scaffolding. Add modes one at a time as the corresponding agent capability lands.

---

## Section 3 — Session management, navigation, context usage, status

| Feature | VK implementation | assistant-ui/react mapping | Priority | Notes |
| --- | --- | --- | --- | --- |
| Session list sidebar | `SessionChatBox.tsx:798-862` (header dropdown — VK does not currently have a dedicated sidebar) | `ThreadListPrimitive.{Root, New, Items, ItemByIndex}` (the list) + `ThreadListItemPrimitive.{Root, Trigger, Title}` (per-item) | P0 | agent-shell should adopt the proper sidebar pattern from day one. Item-level primitives live in a separate namespace. |
| Active session indicator | `SessionChatBox.tsx:819-822` (CheckIcon) | `ThreadListItemPrimitive.Trigger` (active state via `useThreadListItem()` context) | P0 | Declarative. |
| New session button | `SessionChatBox.tsx:804-809` (PlusIcon menu item) | `ThreadListPrimitive.New` | P0 | Direct match. |
| Rename session | `SessionChatBox.tsx:847-862` + `RenameSessionDialog.tsx:1-140` | **No primitive in v0.14** — fully custom dialog + thread-list adapter mutation. | P1 | Library does NOT ship a rename action. Keep VK's `RenameSessionDialog` pattern. |
| Delete session | Not exposed in VK chat scope | `ThreadListItemPrimitive.Delete` (also `Archive` / `Unarchive`) | P1 | Free win — library has it. |
| Session metadata (executor icon + formatted date) | `SessionChatBox.tsx:826-839, 177-210` | Custom inside `ThreadListItemPrimitive.Root` | P1 | Item is generic; metadata is ours. |
| Conversation timeline (virtual scroll, dynamic row heights) | `ConversationListContainer.tsx:1-806` + `useConversationVirtualizer.ts` (TanStack Virtual, dual head/tail) | Custom required (assistant-ui doesn't virtualize) | P1 | Start un-virtualized in v0.1; introduce TanStack Virtual when needed. |
| Scroll-to-bottom auto-stick | `useConversationVirtualizer.ts:92` + `conversation-scroll-commands.ts:26-37` (FollowBottomIntent, NEAR_BOTTOM_THRESHOLD_PX=64) | `useThreadViewportAutoScroll()` (basic match) | P0 | Library covers the basic case; sophisticated anchor-correction is a v0.2 polish. |
| Scroll anchor preservation on streaming (rAF-throttled, 250ms deadline) | `ConversationListContainer.tsx:279-330` (pendingInteractionAnchor, runInteractionAnchorCorrection) | Custom required | P2 | Ship without; revisit if jitter is bad. |
| Scroll-to-previous-message button | `SessionChatBox.tsx:782-788` (ArrowUpIcon) + `findPreviousUserMessageIndex()` | Custom required | P1 | Common UX; small custom component. |
| Jump-to-message navigation | `useScrollCommandExecutor.ts:80` + `JumpToIndexIntent` | Custom required | P2 | Niche. |
| Plan-reveal spacer (dynamic scroll headroom) | `ConversationListContainer.tsx:185, 236-237, 507-509, 532-533, 782-785` | Custom required | SKIP | VK-specific UX; not core to agent-shell. |
| Empty conversation state | `ChatEmptyState.tsx:1-30` | `ThreadPrimitive.Empty` + custom content | P0 | Direct match. |
| Loading conversation state | `ConversationListContainer.tsx:158` + placeholder | `ThreadPrimitive.If` w/ loading predicate | P0 | Direct match. |
| Context usage gauge (token meter) | `ContextUsageGauge.tsx:1-140` (circular SVG, 4-tier status low/medium/high/critical at 50/75/90%, K/M formatting, tooltip) | Custom required | P1 | One of VK's most useful chat-area features. Reproduce. |
| Execution status badge (idle / running / queued / approval-pending / error) | `SessionChatBox.tsx:37-46` (ExecutionStatus enum) + `SessionChatBoxContainer.tsx:66-84` | Custom required | P0 | The whole UI revolves around this state; ship in MVP. |
| Running animation / pulse | `SessionChatBox.tsx:286-290` (`showRunningAnimation`) | Custom required | P1 | Cosmetic but expected. |
| Approval-pending indicator | `SessionChatBoxContainer.tsx:212-242` (`pendingApproval` derived from processes) | Custom required | P2 | Defer with approval mode. |
| Timeout indicator | `SessionChatBox.tsx:100, 373, 420, 460` (`isTimedOut`) | Custom required | P2 | Defer. |
| Error toast / banner | `SessionChatBox.tsx:631-635` (`displayError` aggregates feedback/approval/question/general errors) | Custom required (consider `sonner` or similar) | P1 | Need at least one global error surface in MVP. |
| Multi-agent awareness (which executor is active) | `SessionChatBox.tsx:170, 236, 989-993` (agent prop, `renderAgentIcon`) | Custom required | P2 | v0.1 is single-CLI; defer. |
| Queue-state UI in chat header (queued count) | `SessionChatBox.tsx:530-545` queue badges | Custom required | P2 | Tied to queue mode. |
| Session metadata date formatting | `SessionChatBox.tsx:177-210` (`defaultFormatSessionDate`, `formatDateShortWithTime`) | Custom helper | P1 | Trivial. |
| Conversation history loading (pagination + entry normalization + semantic timeline) | `useConversationHistory` + `deriveConversationEntries` / `Timeline` | Custom required | P0 | The chat thread won't render without this; agent-shell needs its own equivalent (likely simpler — JSONL-based). |
| Scroll-to-bottom affordance show/hide | `ConversationListContainer.tsx` (`onAtBottomChange`) | `useThreadViewportAutoScroll()` exposes the state | P1 | Easy. |

### Custom-required surface area summary (section 3)

About **60%** of section 3 is custom-required. Library covers session list (best win), thread shell, viewport auto-scroll, empty/loading. **Custom for agent-shell**: virtualization, conversation history loading, execution status state machine, context usage gauge, scroll-to-prev-message, error aggregation. v0.1 can ship without the heavy items (virtualization, anchor correction, plan spacer).

---

## Section 4 — Panels, layout, mobile, extras

Agent-shell is **explicitly a chat UI, not an IDE**. Most "panel" features below are SKIP or P2 — listed for completeness so we know we considered them.

| Feature | VK implementation | assistant-ui/react mapping | Priority | Notes |
| --- | --- | --- | --- | --- |
| Two-column desktop layout (left sidebar + center chat) | Subset of `WorkspacesLayout.tsx` | Custom (simple flexbox; no library layout primitives) | P0 | v0.1 ships two-column. |
| Three-column desktop layout (+ right tools panel) | `WorkspacesLayout.tsx` using `react-resizable-panels` | Custom (library has no layout primitives) | P2 | Defer to v0.2 when a right panel actually has content to host. |
| Resizable panel splitters | `react-resizable-panels` `<Separator />` + persisted size via `usePaneSize()` | Custom (library doesn't ship) | P2 | Only meaningful once we add a second pane (i.e. with three-column). |
| Mobile tab mode (chat / changes / etc.) | `Navbar.tsx:95-110` + `MOBILE_TABS` | Custom | P1 | Even chat-only agent-shell benefits from a clean mobile chat layout. |
| Mobile drawer (slide-out left sidebar) | `MobileDrawer.tsx:1-40` | Custom | P1 | Pair with mobile tabs. |
| Left panel: file tree | `FileTree.tsx:1-120` + `FileTreeContainer` | Custom | P2 | Defer; agent-shell is chat-first. |
| Left panel: file search | `FileTreeSearchBar.tsx` + workspace-wide via command bar | Custom | P2 | Defer. |
| Right panel: changes / unified diff viewer | `ChangesPanel.tsx:1-181` (Virtuoso list) + `ChangesPanelContainer` | Custom | P2 | Inline diffs in chat (section 1) cover this for v0.1; full panel deferred to v0.2 alongside three-column layout. |
| Right panel: logs | `LogsContentContainer` + `ProcessListContainer` | Custom | P2 | Inline tool-call expand → logs is enough for v0.1. |
| Right panel: preview (browser iframe) | `PreviewBrowser.tsx:1-80` (URL input + screen sizes + dev server controls) | Custom | P2 | Defer to v0.2; preview by external link in v0.1. |
| Right panel: git | `GitPanel.tsx:1-90` (repo + branch + commits ahead/behind + push) | Custom | P2 | Defer to v0.2. |
| Right panel: terminal | `TerminalPanel.tsx:1-16` (xterm-style) | Custom | SKIP | Out of scope. |
| Right panel: notes | `WorkspaceNotesContainer` | Custom | P2 | Defer. |
| Right-side panel mode switching | `RightSidebar.tsx:36-45` (`rightMainPanelMode` switches between changes/logs/preview) | Custom | P2 | Tied to whichever right panels ship. |
| Inline code click → opens changes panel | `ClickableCodePlugin.tsx:1-118` (Lexical plugin, fuzzy-matches `<code>` against diff paths, calls `onCodeClick`) | Custom (Lexical plugin) | P2 | Strong UX but tied to Lexical + diff panel; defer. |
| Command bar (Cmd+K) | `CommandBar.tsx:180-422` (cmdk-based, repo/branch/status/priority/issue selection) | Custom | P2 | Pull in `cmdk` lib if/when needed. |
| Confirm dialog (conflict resolution etc.) | `ConfirmDialog.tsx:1-114` (NiceModal wrapper) | Custom (or use Radix Dialog directly) | P1 | Needed in v0.1 because Delete-session (P1, section 3) requires confirmation. Thin Radix Dialog wrapper is enough. |
| PR review comments display | `pr-comment-card.tsx`, `pr-comment-node.tsx` (compact/full/list, syntax-highlighted hunks) | Custom | P2 | Defer. |
| Plan approval card (cross-link with section 1) | `ChatApprovalCard.tsx:1-45` (variant="plan", collapsible) | Custom inside chat thread | P2 | Defer with approval mode. |
| User feedback entry / form | `SessionChatBox.tsx:45, 94-161` `FeedbackModeProps` | Custom inside composer (section 2) | P2 | Defer. |
| Todo list panel | `ChatTodoList.tsx:1-71` | Custom inline component (not a separate panel) | P1 | Renders inline in chat (section 1). |
| Session notes / title editing UI | `WorkspaceNotesContainer` + inline title-edit | Custom | P2 | Defer. |
| Context bar (floating draggable toolbar) | `ContextBar.tsx:1-150+` + `ContextBarContainer.tsx` + `useContextBarPosition.ts` (snap to 6 positions) | Custom (floating toolbar + position manager) | P2 | Cool but not chat-critical; defer. |
| Left sidebar: workspaces / sessions list | `WorkspacesSidebarContainer.tsx` referenced in `WorkspacesLayout.tsx:24` | Use `ThreadListPrimitive` (section 3) | P0 | Already covered as session list. |
| Logs / process list (build/test stderr) | `LogsContentContainer`, `ProcessListContainer` | Custom | P2 | Defer; show as inline tool output in v0.1. |
| Dev server toggle & controls | `PreviewBrowser.tsx:59-76` + `ContextBarContainer.tsx:81-88` | Custom | P2 | Defer. |

### Recommended scope for agent-shell v0.1 (panels & layout)

**Ship in v0.1:**

1. Two-column layout — left session list, center chat. (Skip the right panel until something needs it.)
2. Mobile-responsive chat (single-pane, large input).
3. Inline diffs and inline tool-call expands (covered in section 1) — no dedicated changes panel yet.
4. A confirm dialog (Radix Dialog or simple modal) for destructive actions when they appear.
5. `ThreadListPrimitive`-driven session list with rename/delete/new.

**Defer to v0.2+:**

- Three-column layout with `react-resizable-panels`.
- Right panel modes: changes / logs / preview / git / notes.
- Command palette (Cmd+K).
- Floating context bar.
- File tree + file search.
- Plan approval card + ask-question banner (with the matching composer modes).
- PR review comments.
- Inline-code-click → changes panel (Lexical plugin).

**Explicitly never reproduce in agent-shell:**

- Terminal emulator (xterm.js or similar).
- Plan-reveal spacer (VK-internal scroll trick).
- Workspace branch/repo integration UI (agent-shell isn't a VK replacement).
- Persisted UI preferences keyed per workspace (agent-shell is single-process; no workspace concept yet).

---

## Cross-cutting summary

| Bucket | P0 | P1 | P2 | SKIP | Rows |
| --- | --- | --- | --- | --- | --- |
| Section 1 (messages / tools / thinking) | 12 | 12 | 10 | 1 | 35 |
| Section 2 (composer / agent controls) | 6 | 7 | 13 | 0 | 26 |
| Section 3 (session / nav / status / context) | 8 | 10 | 6 | 1 | 25 |
| Section 4 (panels / layout / extras) | 2 | 4 | 19 | 1 | 26 |
| **Total** | **28** | **33** | **48** | **3** | **112** |

(Counts updated post-review. Some rows describe multiple sub-features but counted once each.)

### What this implies for agent-shell v0.1

The v0.1 surface comes out to roughly:

- **Chat thread** with user/assistant/system/error messages, markdown + code blocks, streaming indicators, tool-call one-liners with status, empty state. (Mostly library-driven via `MessagePrimitive` + custom `Text` + per-tool `ToolUI`.)
- **Composer** in normal mode only (input + send + stop + Cmd+Enter), powered by `ComposerPrimitive`.
- **Session sidebar** via `ThreadListPrimitive` with new/rename/delete + executor icon + formatted date.
- **Custom shell**: execution status badge, context usage gauge, scroll-to-prev-message, error banner, conversation history loading from JSONL.
- **Two-column desktop** + mobile chat-only single-pane.

Everything else (modes, panels, command bar, virtualization polish, plan-reveal spacer, multi-agent UI) ships in v0.2+ once core is solid.

### Risks to flag

1. **Markdown / code rendering decision is upstream of everything.** Whether to keep VK's Lexical-based `WYSIWYGEditor` (and its `ClickableCodePlugin`, `CodeHighlightPlugin`, etc.) or replace with `react-markdown` + Shiki/Prism affects the migration path for sections 1, 2, and the inline-code-click feature in section 4. Decide before implementation lands.
2. **Aggregated tool/diff entries** are layout-level, not message-part-level. They will not "fall out" of `MessagePrimitive` — plan a custom passes-over-message-list step if we want them in v0.1.
3. **Conversation history loading** is the single biggest custom surface. The shape of `JSONL → assistant-ui external store` translation determines how cleanly the rest of the chat works. Get this right early.
4. **Virtualization tradeoff.** Shipping un-virtualized in v0.1 is fine for the demo; long-running sessions will hit perf walls. Plan for TanStack Virtual integration as a known v0.2 task.

---

## Next steps

1. User annotates this doc with final priority guidance per row.
2. Reconcile with the `feature/agent-shell-poc` epic + child stories in VK; create stories for any P0 features that don't yet have one.
3. Pick the first P0 stories (likely: chat thread skeleton, composer normal mode, session sidebar) and dispatch implementation workspaces via `start_workspace_session`.
