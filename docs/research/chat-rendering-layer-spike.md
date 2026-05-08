---
title: "Chat rendering layer — integration spike (Phase 1-6)"
description: "Concrete integration plan for replacing only Vibe Kanban's chat rendering layer, refining Area D Path C with file-level depth and a per-feature × per-candidate matrix"
---

## Executive summary

- This spike refines Area D's Path C into an implementation plan: keep `MsgStore`, `useConversationHistory`, the Rust backend, the JSON Patch WebSocket transport, and most of `SessionChatBoxContainer`; replace only the visual presentation layer in `packages/web-core/src/features/workspace-chat/ui/` and the chat primitives in `packages/ui/src/components/Chat*.tsx`.
- VK's rendering surface is large but enumerable: 11 `NormalizedEntryType` variants × 11 `ActionType` variants, 3 aggregated-group renderers, ~20 `Chat*` primitive components, a custom virtualizer (`useConversationVirtualizer`) coupled to a 5-stage derivation pipeline, and a 1130-line composer container. None of the existing OSS chat libraries cover this surface natively; they all need extension.
- **assistant-ui** is the only candidate where the data model (`ThreadMessageLike` with structured `content` parts and `data-*` custom parts) maps cleanly onto VK's `NormalizedEntry[]` without retransforming the JSON Patch stream — `ExternalStoreRuntime` lets `useConversationHistory` drive the runtime directly.
- **CopilotKit + AG-UI** is architecturally cleaner long-term, but requires a new SSE endpoint that re-emits AG-UI events, doubling the migration surface. AG-UI's `StateDelta` already uses RFC 6902, so the transport could in principle be reused — but `useCopilotChat` does not consume raw JSON Patch directly.
- **AionUi** is a packaged Electron app, not an embeddable rendering library. It cannot be adopted as a layer; a fork would be Path B (12-20 PW), out of scope here.
- **deep-chat**, **Vercel AI SDK UI**, and **mallahyari/agentic-chat-ui** are non-starters for the rendering layer: deep-chat is a chatbot embed, AI SDK UI assumes its own transport with no external-store path documented, and mallahyari is a spike repo.
- **Verdict**: assistant-ui via `ExternalStoreRuntime`, with VK keeping every `Chat*` primitive as the renderer for `data-vk-*` custom parts. **Revised effort: 4-6 PW** for v0.1 POC (slightly higher than Area D's 3-5 PW once the composer migration risk is priced in).
- **Composer recommendation**: keep VK's `SessionChatBoxContainer` entirely; embed `<AssistantRuntimeProvider>` around it and the conversation list, but render VK's existing `SessionChatBox` instead of `<ComposerPrimitive>`. Composer wiring uses `useThreadRuntime().append()` only as a fallback path for branching/edit-and-rerun.

## Phase 1 — VK rendering surface (enumeration)

### A. `NormalizedEntryType` variants

From `shared/types.ts:714` and rendered in `DisplayConversationEntry.tsx:348-441`:

| Variant | Rendered by | File | Complexity | VK-specific? |
|---|---|---|---|---|
| `user_message` | `UserMessageEntry` → `ChatUserMessage` | `DisplayConversationEntry.tsx:706-769` | Medium (edit/reset/fork buttons, greyed state via `MessageEditContext`) | Edit-and-rerun is VK-specific; markdown bubble is generic |
| `assistant_message` | `AssistantMessageEntry` → `ChatAssistantMessage` | `:875-899` | Small (markdown only) | Generic |
| `thinking` | `ChatThinkingMessage` | `:382-397`, `packages/ui/.../ChatThinkingMessage.tsx` | Small (collapsible block) | Generic |
| `system_message` | `SystemMessageEntry` → `ChatSystemMessage` | `:1028-1047` | Small | Generic |
| `error_message` | `ErrorMessageEntry` → `ChatErrorMessage` | `:1118-1133` | Small | Generic |
| `tool_use` | `renderToolUseEntry` (large dispatch — see B) | `:164-297` | Large | Highly VK-specific |
| `next_action` | Returns `null` (rendered in chrome) | `:407-409` | N/A | VK-specific |
| `token_usage_info` | Returns `null`; routed via `useSetTokenUsageInfo` to header gauge | `:411-413`, `ConversationListContainer.tsx:347` | N/A | VK-specific |
| `loading` | `LoadingEntry` (animated skeleton) | `:858-870` | Small | VK-specific (added by `makeLoadingPatch`) |
| `user_feedback` | `UserFeedbackEntry` (red banner with denied tool name) | `:773-806` | Medium | VK-specific |
| `user_answered_questions` | `UserAnsweredQuestionsEntry` (Q/A list) | `:810-854` | Medium | VK-specific |

### B. `ActionType` subtypes (inside `tool_use`)

From `shared/types.ts:728` and `DisplayConversationEntry.tsx:164-297`:

| Action | Renderer | Complexity | Status states handled |
|---|---|---|---|
| `file_read` | `ToolSummaryEntry` (or aggregated into `ChatAggregatedToolEntries`) | Small | created/success/failed/denied/timed_out |
| `file_edit` | `FileEditEntry` → `ChatFileEntry` with `DiffViewBody` from `PierreConversationDiff`; per-`change` rendering for `write`/`delete`/`rename`/`edit` | **Large** (parses unified_diff via `parseDiffStats`, computes additions/deletions, "Open in Changes", "Open in VSCode") | Auto-expands when `pending_approval` |
| `command_run` | Branches: scripts (`Setup/Cleanup/Archive/Tool Install`) → `ScriptEntryWithFix` with fixer dialog; otherwise `ToolSummaryEntry` (with command + truncated output, "view in panel") | **Large** | Includes exit-code parsing |
| `search` | `ToolSummaryEntry` (or aggregated) | Small | All |
| `web_fetch` | `ToolSummaryEntry` (or aggregated, `command_run_fetch`) | Small | All |
| `tool` | `ToolSummaryEntry` with JSON-stringified result.value | Small | All |
| `task_create` | `SubagentEntry` → `ChatSubagentEntry` (subagent name + result body) | Medium | All |
| `plan_presentation` | `PlanEntry` → `ChatApprovalCard` (auto-expands on pending) | Medium | Suppresses empty placeholder plans |
| `todo_management` | `TodoManagementEntry` → `ChatTodoList` | Medium | Renders todo list with status/priority |
| `ask_user_question` | Returns `null` in transcript; routed to `askQuestionMode` in composer | N/A | VK-specific |
| `other` (and pending-approval fallback) | `GenericToolApprovalEntry` → `ChatApprovalCard` | Medium | pending_approval auto-expanded |

All `tool_use` rendering is VK-specific. The closest a generic chat library gets is "tool call card with arguments + result"; none ship a unified-diff viewer, todo-list card, plan-approval card, or script-fixer dialog.

### C. Aggregations

From `packages/web-core/src/shared/lib/aggregateEntries.ts` (referenced via `aggregatedGroup`/`aggregatedDiffGroup`/`aggregatedThinkingGroup` in `DisplayConversationEntry.tsx:321-339`):

- **AGGREGATED_GROUP** → `ChatAggregatedToolEntries`. Collapses consecutive `file_read` / `search` / `web_fetch` / `command_run_{read,search,edit,fetch}` into one expandable card with header label/icon (`Read`, `Search`, `Fetched`, `Edit`, `Fetch`) and per-row drilldown into the logs panel.
- **AGGREGATED_DIFF_GROUP** → `ChatAggregatedDiffEntries`. Collapses consecutive `file_edit` for the same file path; renders one combined diff per file with status, additions/deletions, "Open in Changes/VSCode".
- **AGGREGATED_THINKING_GROUP** → `ChatCollapsedThinking`. Collapses `thinking` entries from previous (non-tail) turns; current-turn thinking remains expanded.

### D. Streaming behaviour

- Wire transport: WebSocket emitting `{"JsonPatch":[Op...]}` and `{"finished":""}` (`streamJsonPatchEntries.ts:42-104`).
- Apply path: rAF-batched `produce()` (Immer) into a single `{entries: E[]}` snapshot with structural sharing; `dedupeOps` keeps last-write-wins per `path` within a frame (`streamJsonPatchEntries.ts:70-81, 183-190`).
- Higher-level batching: `ConversationListContainer.tsx:179-186` re-batches the upstream stream on a second rAF (TanStack Virtual has no internal batching, unlike Virtuoso).
- Derivation: 5-stage pipeline — patches → `deriveConversationTurns` → `deriveConversationEntries` (adds synthetic loading + nextAction) → `deriveConversationTimeline` → aggregator → `ConversationRow[]`.
- Tool-input streaming: tool entries arrive partial; `applyUpsertPatch` mutates the same array index as args/output stream, so cards visibly fill.
- Thinking deltas: `thinking` entries stream same as `assistant_message`; current-turn thinking is shown live, prior-turn thinking gets aggregated.

### E. Composer (`SessionChatBoxContainer.tsx`)

Three modes (`existing-session` / `new-session` / `placeholder`, lines 113-141), driving:

- `WYSIWYGEditor` for input.
- `ModelSelectorContainer` (executor / variant / model / reasoning effort) wired through `useExecutorConfig`.
- Attachments via `useSessionAttachments` (drag-drop, paste-image).
- Queue via `useSessionQueueInteraction` (mid-turn enqueue, queued message preview, cancel).
- Approval mode via `useApprovalFeedbackOptional` + `useApprovalMutation`.
- Edit mode via `useMessageEditContext` + `useSessionMessageEditor` + conflict detection (`ResolveConflictsDialog`).
- Send via `useSessionSend` + `buildAgentPrompt` (slash-command parsing, review-comment injection).
- Action bar: `Actions` enum, dynamic visibility through `useActionVisibilityContext`.
- `SessionChatBox` from `@vibe/ui` is the visual shell; container is purely state.

### F. Context tracking

- `token_usage_info` entries pulled out of the transcript and pushed into `EntriesContext` via `useSetTokenUsageInfo`; consumed by header gauge using `useTokenUsage`.
- Gauge component lives outside the chat list (in chat header chrome).
- Capability-gated by `BaseAgentCapability.CONTEXT_USAGE`.

### G. Approval / HITL

- `ChatApprovalCard` for `plan_presentation` and generic `pending_approval` tools.
- `ChatFileEntry` auto-expands on `pending_approval` (file-edit approvals).
- `ask_user_question` is routed away from the transcript and renders in the composer (`askQuestionMode`).
- Mid-turn enqueue handled by composer queue; not a separate UI element.

### H. Navigation / actions

- Edit-and-rerun: `MessageEditContext.startEdit` → `useMessageEditRetry`. Greys out following entries via `isEntryGreyed`.
- Scroll: `scrollToPreviousUserMessage`, `scrollToBottom`, `scrollToEntryByPatchKey`, `getVisibleUserMessagePatchKey` exposed via `useImperativeHandle` on `ConversationListHandle`.
- Reset: `useResetProcess` per-process.
- Copy raw logs: routed through `useLogsPanelActions().viewToolContentInPanel` and `viewProcessInPanel`.

### I. Mobile UX

- Virtualization via TanStack Virtual with a streaming-aware unvirtualized tail (`ALWAYS_UNVIRTUALIZED_TAIL_ROWS=8`, streaming buffer 24 rows). The unvirtualized tail exists because measure() during streaming caused jitter — see comment at `ConversationListContainer.tsx:469-473`.
- Composer is desktop-shaped; no PWA / touch optimization documented.
- Scroll anchor pinning via `[data-scroll-anchor-target]` and a 250ms post-click correction loop (`:281-330`).

## Phase 2 — Per-candidate × per-feature matrix

NATIVE = ships first-class; EXTENSIBLE = primitive extension point exists; BRIDGE = needs a custom adapter; NOT-SUPPORTED = no path.

| VK feature | assistant-ui | CopilotKit / AG-UI | AionUi | deep-chat | Vercel AI SDK UI |
|---|---|---|---|---|---|
| User message (markdown) | NATIVE | NATIVE | NATIVE | NATIVE | NATIVE |
| Assistant message (markdown stream) | NATIVE | NATIVE (`TEXT_MESSAGE_CONTENT`) | NATIVE | NATIVE | NATIVE |
| Thinking / reasoning collapsible | EXTENSIBLE (`data-thinking` part + custom renderer) | NATIVE (`Reasoning*` events; CopilotKit has UI) | UNKNOWN | NOT-SUPPORTED | EXTENSIBLE |
| Aggregated thinking (prior turns) | BRIDGE (custom part rendering a list) | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Tool call card (generic) | EXTENSIBLE (`type: tool-call` part + custom UI) | NATIVE (generative UI / `renderToolCall`) | NATIVE (built-in) | EXTENSIBLE | EXTENSIBLE |
| `file_edit` w/ unified diff | BRIDGE (keep `ChatFileEntry`+`DiffViewBody` inside `data-file-edit`) | BRIDGE | EXTENSIBLE (file/diff preview built in, but coupled to AionUi project model) | NOT-SUPPORTED | BRIDGE |
| Aggregated diff (consecutive edits per file) | BRIDGE (custom part) | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Aggregated read/search/fetch group | BRIDGE | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Plan / approval card | BRIDGE (custom part w/ status) | NATIVE (`useInterrupt`) | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Todo list card | BRIDGE | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Subagent / `task_create` card | BRIDGE | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Script entry + fixer dialog | BRIDGE (VK component, untouched) | BRIDGE | NOT-SUPPORTED | NOT-SUPPORTED | BRIDGE |
| User feedback (denied tool banner) | BRIDGE | NATIVE (`ToolCallResult` with rejection) | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| `user_answered_questions` history | BRIDGE | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Loading skeleton row | NATIVE (`status: 'in_progress'`) | NATIVE (lifecycle events) | NATIVE | NATIVE | NATIVE |
| Streaming text (token-level) | NATIVE | NATIVE | NATIVE | NATIVE | NATIVE |
| Streaming tool args / partial JSON | EXTENSIBLE (mutate part in place) | NATIVE (`ToolCallArgs/Chunk`) | NATIVE | NOT-SUPPORTED | EXTENSIBLE |
| Composer w/ model+reasoning selector | BRIDGE (use VK composer instead of `ComposerPrimitive`) | BRIDGE | NATIVE (built into AionUi shell) | NATIVE | EXTENSIBLE |
| Attachments (drag/drop, paste-image) | NATIVE (`Attachment` API) | NATIVE | NATIVE | NATIVE | EXTENSIBLE |
| Queue (mid-turn enqueue UI) | BRIDGE | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Edit-and-rerun (greys subsequent entries) | NATIVE (`onEdit` + branching) | NATIVE (branch via `messages` mutation) | UNKNOWN | NOT-SUPPORTED | EXTENSIBLE |
| Branching / fork | NATIVE (`BranchPickerPrimitive`, `ExportedMessageRepository.fromBranchableArray`) | NATIVE | UNKNOWN | NOT-SUPPORTED | NOT-SUPPORTED |
| Cancel / interrupt run | NATIVE (`onCancel`) | NATIVE | NATIVE | NATIVE | NATIVE |
| Mid-turn HITL (`useInterrupt` semantics) | BRIDGE (no native interrupt protocol; reuse VK approval flow) | NATIVE (`useInterrupt`) | NATIVE (ACP `permission_request`) | NOT-SUPPORTED | NOT-SUPPORTED |
| Context-usage gauge | EXTERNAL (keep VK component in chrome) | EXTERNAL | EXTERNAL | EXTERNAL | EXTERNAL |
| Auto-scroll w/ at-bottom detection | NATIVE | EXTENSIBLE | NATIVE | NATIVE | NATIVE |
| Scroll-to-previous-user-message | BRIDGE (use thread runtime + DOM query like today) | BRIDGE | UNKNOWN | NOT-SUPPORTED | BRIDGE |
| Virtualization | NOT-SUPPORTED out-of-box (no built-in virtualizer documented; auto-scroll viewport only) | NOT-SUPPORTED | UNKNOWN | NOT-SUPPORTED | NOT-SUPPORTED |
| Markdown w/ code highlight + WYSIWYG editor | EXTENSIBLE (replace `MessagePrimitive.Content` text part) | EXTENSIBLE | NATIVE (PDF/Office/code viewers) | NATIVE | NATIVE |

Two cells flag as "NOT-SUPPORTED out-of-box" for assistant-ui that matter most: **virtualization** and **mid-turn HITL**. The first is fixable (drop into TanStack Virtual inside a custom `ThreadPrimitive.Messages` or use the assistant-ui Viewport directly — VK's measured tail trick stays untouched). The second is acceptable for v0.1: VK's existing approval flow is a UI concern that lives in custom message parts, not a protocol concern.

## Phase 3 — Streaming deep dive

### VK current

WebSocket → `JsonPatch` ops → rAF-batched Immer → snapshot replacement → `useConversationHistory` callback → derivation pipeline → `setFilteredEntries`. Smooth streaming achieved by:

1. dedupe per path within a single rAF (so 50 token deltas to `/entries/12/content` collapse to one replace);
2. memoized `ConversationRow[]` so unchanged rows skip render;
3. keeping the streaming tail unvirtualized so TanStack Virtual doesn't re-measure mid-stream.

### assistant-ui

Per the External Store docs, streaming is **full snapshot updates, not deltas**. The pattern is to mutate the assistant message in place each chunk, replacing `content` arrays on every update. With React reconciliation alone this is fine for short messages but quadratic for long ones; for VK-scale transcripts (hundreds of entries, multi-KB tool outputs) this needs Immer or structural-sharing equivalent on the bridge side.

**Implication**: keep VK's existing rAF-batched Immer pipeline. The `messages` array fed into `ExternalStoreRuntime` is a derived view of the same `ConversationRow[]` we already produce. assistant-ui never sees the JSON Patch wire format; it sees the materialized list and re-renders only changed messages by `id`.

### CopilotKit + AG-UI

AG-UI events are dual-mode: `TextMessageContent`/`ToolCallArgs` carry `delta` strings that clients concatenate, while `StateDelta` carries RFC 6902 JSON Patch ops. VK's existing patch stream could be wrapped in `StateDelta` events — but `useCopilotChat`'s message model is the consumer of `MessagesSnapshot`/`TextMessage*`, not `StateDelta`. Adopting AG-UI fully means rewriting the Rust emit side to produce the AG-UI event taxonomy, not just rewrapping JSON Patches.

**Implication**: not viable for a "rendering-only" spike. Add another 4-6 weeks for the SSE bridge.

### AionUi

Streams from CLI processes via ACP (JSON-RPC over stdio, JSONL over IPC) inside Electron's main process. The renderer consumes parsed events. Not relevant for an embeddable layer because there is no embeddable layer.

### Concrete answer to "can each candidate consume VK's JSON Patches?"

| Candidate | Can consume JSON Patch directly? | Migration path |
|---|---|---|
| assistant-ui | No, but doesn't need to — `ExternalStoreRuntime` consumes whatever shape you give it. JSON Patch keeps applying to VK's existing snapshot; the bridge maps snapshot → `ThreadMessageLike[]`. | Lowest cost. |
| CopilotKit | No. Needs AG-UI events on the wire. | Highest cost. |
| Vercel AI SDK | No. Expects AI SDK Data Stream Protocol. | Equivalent to CopilotKit cost. |
| AionUi | N/A (not embeddable). | Fork only. |
| deep-chat | Custom event handlers possible, but no rich tool/diff slots. | Not pursued. |

## Phase 4 — Composer coexistence

VK's composer is irreplaceable in any reasonable timeline:

- Three modes (`existing` / `new` / `placeholder`) with mode-specific data deps (sessions list, workspace id).
- Edit mode driven by `MessageEditContext` and `useMessageEditRetry` with conflict-resolution dialog.
- Approval mode (`askQuestionMode` for `ask_user_question`) with timeout handling.
- Queue UI driven by `useSessionQueueInteraction`.
- `ModelSelectorContainer` (model + variant + reasoning effort + executor) deeply tied to `useExecutorConfig` / `useUserSystem` / `useExecutionProcesses` capabilities.
- `Actions` enum-driven action bar.

| Candidate | Brings own composer? | Disable-able? | Embed VK composer alongside? | Risk |
|---|---|---|---|---|
| assistant-ui | Yes (`ComposerPrimitive`) but **fully optional**; primitives compose à-la Radix. | Yes — just don't render `<ComposerPrimitive>`. Append via `useThreadRuntime().append()` from VK's composer. | **Yes**, cleanly. Wrap both `<ConversationList>` and VK's `<SessionChatBoxContainer>` inside one `<AssistantRuntimeProvider>`. | **Low** |
| CopilotKit | Yes (`<CopilotChat>`) but headless mode (`useCopilotChat`) gives `messages` + `appendMessage` only. | Yes (headless). | Yes; VK composer calls `appendMessage`. | Medium |
| AionUi | Composer is intrinsic to its shell. | No. | No (Electron app). | N/A |

**Decision**: keep `SessionChatBoxContainer` exactly as-is. The Phase 5 bridge wires its `useSessionSend` output into `runtime.append()` only on greenfield branches; today's `send` mutation continues to drive the Rust backend, which emits patches that flow back into the runtime via the bridge.

## Phase 5 — Bridge architecture sketch (assistant-ui)

### File layout

New files (all under `packages/web-core/src/features/workspace-chat/`):

- `runtime/useVkAssistantRuntime.ts` — builds `ExternalStoreRuntime` from `useConversationHistory` output.
- `runtime/normalizedEntryToThreadMessage.ts` — pure mapper: `ConversationRow[] → ThreadMessageLike[]`.
- `runtime/parts/` — one component per VK custom part type:
  - `VkToolUsePart.tsx` (dispatches to existing `Chat*` primitives)
  - `VkThinkingPart.tsx`
  - `VkAggregatedGroupPart.tsx`
  - `VkAggregatedDiffPart.tsx`
  - `VkAggregatedThinkingPart.tsx`
  - `VkUserFeedbackPart.tsx`
  - `VkLoadingPart.tsx`
- `ui/AssistantUiConversationList.tsx` — replaces `ConversationListContainer.tsx` view layer; keeps the same `ConversationListHandle` ref API for `SessionChatBoxContainer` consumers.

Files preserved verbatim:

- All of `packages/ui/src/components/Chat*.tsx`.
- `streamJsonPatchEntries.ts`, `useConversationHistory`, `MsgStore`, `deriveConversationEntries`, `aggregateEntries`, `deriveConversationTimeline`, `conversation-row-model`.
- `SessionChatBoxContainer.tsx` (1130 lines) — untouched.
- All Rust (`crates/server`, executors, normalization).

### Function signatures

```ts
// runtime/normalizedEntryToThreadMessage.ts
export function normalizedEntryToThreadMessage(
  row: ConversationRow,
): ThreadMessageLike {
  // map by row family: agent_user, agent_assistant, agent_thinking,
  // agent_tool_use, aggregated_*, loading, user_feedback,
  // user_answered_questions, system_message, error_message
}

// runtime/useVkAssistantRuntime.ts
export function useVkAssistantRuntime(args: {
  rows: ConversationRow[];
  isRunning: boolean;
  onSend: (text: string) => Promise<void>;     // delegates to useSessionSend
  onCancel: () => void;                          // delegates to existing cancel mutation
  onEdit: (messageId: string, content: string) => Promise<void>;
}): AssistantRuntime {
  const messages = useMemo(() =>
    rows.map(normalizedEntryToThreadMessage), [rows]);
  return useExternalStoreRuntime({
    messages,
    isRunning,
    onNew: (m) => onSend(extractText(m)),
    onCancel,
    onEdit,
    setMessages: undefined, // VK is single-branch for v0.1
  });
}
```

### Custom-part rendering wiring

```tsx
// AssistantUiConversationList.tsx (sketch)
<AssistantRuntimeProvider runtime={vkRuntime}>
  <ThreadPrimitive.Root>
    <ThreadPrimitive.Viewport>
      <ThreadPrimitive.Messages
        components={{
          UserMessage: VkUserMessage,        // wraps ChatUserMessage
          AssistantMessage: VkAssistantMessage,
          // assistant-ui dispatches by content part type:
          //   text -> default markdown
          //   tool-call -> default tool-call UI; we override below
        }}
      />
    </ThreadPrimitive.Viewport>
  </ThreadPrimitive.Root>
</AssistantRuntimeProvider>
```

VK custom parts use the documented `data-*` prefix, e.g. `{ type: 'data-vk-tool-use', data: NormalizedEntry }`, dispatched by a switch in `VkAssistantMessage`.

### Approval card

`ChatApprovalCard` becomes the renderer for any `data-vk-tool-use` part whose `data.entry_type.status.status === 'pending_approval'` — exactly the same dispatch logic as today, preserving auto-expand behaviour. Approval submission still goes through `useApprovalMutation` from the composer.

### Context gauge

Stays outside the runtime. `useSetTokenUsageInfo` continues to be called from `useVkAssistantRuntime` (or — simpler — kept in `useConversationHistory` as it is today). The header gauge is unaware of assistant-ui.

### Virtualization

assistant-ui's `Viewport` does auto-scroll but no list virtualization. For VK's transcript sizes this is a real concern. Two options for the POC:

1. v0.1: ship without virtualization; rely on assistant-ui's viewport. Acceptable up to ~500 rows.
2. v0.2: re-introduce TanStack Virtual inside a custom `Messages` component (assistant-ui primitives don't lock the layout — `ThreadPrimitive.Messages` accepts a custom rendering strategy). Reuse VK's existing `useConversationVirtualizer` largely as-is.

The streaming-tail trick, scroll anchor pinning, and "scroll to previous user message" all live in the wrapper, not in assistant-ui.

## Phase 6 — POC scope

### v0.1 (must work; 4-6 PW)

- [ ] `<AssistantRuntimeProvider>` wired from `useConversationHistory`.
- [ ] `normalizedEntryToThreadMessage` mapper for all 11 entry-type variants (text-only fallback for tool_use is OK).
- [ ] `VkUserMessage` / `VkAssistantMessage` components with markdown via existing `ChatMarkdown`.
- [ ] Streaming: token-level smoothness verified (rAF-batched Immer remains upstream of `messages` derivation).
- [ ] Thinking entries collapse using existing `ChatThinkingMessage`.
- [ ] Composer: VK's `SessionChatBoxContainer` continues to send via `useSessionSend`. Runtime's `onNew` plumbed but not strictly required.
- [ ] Cancel works (`onCancel` → existing cancel mutation).
- [ ] Auto-scroll-to-bottom on new entries; "at bottom" detection drives scroll button.
- [ ] No virtualization (acceptable cost for v0.1).

### v0.2+ (defer)

- File-edit diff cards (`ChatFileEntry`+`DiffViewBody`) wired as `data-vk-tool-use` part renderers.
- Aggregated groups (`ChatAggregatedToolEntries`, `ChatAggregatedDiffEntries`, `ChatCollapsedThinking`).
- `ChatTodoList`, `ChatSubagentEntry`, `ChatScriptEntry`+fixer.
- `ChatApprovalCard` for plan + generic pending approvals (text fallback in v0.1).
- Edit-and-rerun via `onEdit`.
- TanStack Virtual reintroduction.
- Mobile composer polish, dictation (assistant-ui native).
- Branching via `BranchPickerPrimitive`.

### Out of scope for the spike

- Mid-turn HITL (`useInterrupt`-style protocol) — separate research; VK's existing approval flow keeps working through the custom-part path.
- Conversation forking semantics on the backend — separate.
- AG-UI SSE endpoint — Path A territory, not Path C.
- Any Rust changes whatsoever.

## Risks and unknowns

1. **No native virtualization in assistant-ui** — the largest unknown. If reintroducing TanStack Virtual into a custom `Messages` renderer is harder than expected (e.g. assistant-ui's `Viewport` measurements conflict with TanStack's), v0.1 may ship without virtualization and a 500-entry soft limit. Mitigation: profile early; if blocking, layer VK's existing virtualizer outside `ThreadPrimitive.Messages`.
2. **Streaming pattern mismatch** — assistant-ui's official pattern replaces `content` arrays per chunk. Our pipeline already emits new `ConversationRow[]` arrays via Immer, so the React surface gets shallow-changed objects per render. Tested case: `produce()` keeps unchanged messages identical by reference, so `<MessagePrimitive>` should bail out via memo. Needs to be verified with a synthetic test.
3. **`MessageEditContext` greys following entries** — this requires reading/writing into rendered children. Today it's a React context wrapping the list; that pattern still works under `<AssistantRuntimeProvider>` (contexts compose). Low risk.
4. **`ConversationListHandle` imperative API** — six methods (`scrollToPreviousUserMessage`, `scrollToBottom`, `adjustScrollBy`, `getScrollElement`, `scrollToEntryByPatchKey`, `getVisibleUserMessagePatchKey`). All reach into the DOM by `[data-row-index]` / `[data-semantic-key]` attrs. A custom rendering layer must keep emitting those attrs. Low risk.
5. **`SessionChatBoxContainer` coupling** — relies on `useEntries` / `useTokenUsage` from `EntriesContext`; those are populated by the conversation list's flush. The new wrapper must keep `setEntries(derivedEntries.entries)` and `setTokenUsageInfo(derivedEntries.latestTokenUsageInfo)` calls intact. Trivial.
6. **JSON Patch bug class (VIB-33)** — the bugs are mostly TanStack-Virtual measure jitter and rAF/scroll-anchor race conditions. Removing both (or replacing TanStack with assistant-ui's viewport) addresses many of them by deletion. Net positive.
7. **VK uses `WYSIWYGEditor` (custom Lexical-like)** — assistant-ui ships `@assistant-ui/react-lexical` but this is for the composer, which we're not replacing. No conflict.
8. **assistant-ui maturity** — 10k stars, MIT, last release `@assistant-ui/react-lexical@0.2.0` 2026-05-07. Active. Not a risk per se, but a dependency to track.

## Final verdict

**Adopt assistant-ui via `ExternalStoreRuntime` for the rendering layer only. Keep every byte of VK's data pipeline, Rust backend, and composer.**

Concrete shape:

- One new runtime hook (`useVkAssistantRuntime`) builds `ThreadMessageLike[]` from existing `ConversationRow[]`.
- Every `Chat*` primitive in `packages/ui/src/components/` is preserved as the renderer for the corresponding `data-vk-*` custom message part.
- `SessionChatBoxContainer` is wrapped in `<AssistantRuntimeProvider>` but otherwise untouched.
- v0.1 ships without virtualization and with text-fallback tool cards; v0.2 reintroduces both.

**Revised effort estimate: 4-6 PW** for v0.1 (Area D's 3-5 PW understated the composer coexistence + virtualization-loss work).

**When to escalate to Path A (CopilotKit + AG-UI)**: only if mid-turn HITL via `useInterrupt` semantics becomes a hard product requirement (VIB-48). Path C addresses VIB-33 (the immediate fragility) without committing to a transport rewrite.

**Do not pursue Path B (AionUi fork)** as a rendering-layer move — AionUi is not embeddable.

## Sources

- `area-d-session-chat.md`, `chat-shell-deep-research-report.md` (in-repo).
- VK source: `packages/web-core/src/features/workspace-chat/ui/{ConversationListContainer,DisplayConversationEntry,SessionChatBoxContainer}.tsx`; `packages/web-core/src/shared/lib/{streamJsonPatchEntries,aggregateEntries}.ts`; `shared/types.ts`.
- assistant-ui ExternalStoreRuntime: https://www.assistant-ui.com/docs/runtimes/custom/external-store
- assistant-ui ComposerPrimitive: https://www.assistant-ui.com/docs/api-reference/primitives/Composer
- assistant-ui ThreadRuntime: https://www.assistant-ui.com/docs/api-reference/runtimes/ThreadRuntime
- assistant-ui repo: https://github.com/assistant-ui/assistant-ui
- AG-UI events: https://docs.ag-ui.com/concepts/events
- AionUi repo: https://github.com/iOfficeAI/AionUi
- Vercel AI SDK overview: https://ai-sdk.dev/docs/ai-sdk-ui/overview
