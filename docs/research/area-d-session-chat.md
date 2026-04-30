---
title: "Area D — Session Chat UI: Extended Research"
description: "Currency check and migration paths extending the prior chat-shell deep research report"
---

## Executive summary

This report extends `chat-shell-deep-research-report.md` with an April 2026 currency check, three previously-unevaluated alternatives (assistant-ui, Vercel AI SDK Elements, Mastra Studio) plus four spot checks (Rivet, Khoj, OpenWebUI, deep-chat), and three concrete migration paths from Vibe Kanban's current pipeline. The prior report's high-level verdict still holds: **CopilotKit + AG-UI is the best architectural foundation**, **AionUi is the best fork candidate**, and **LibreChat / LangChain Agent Chat UI / CloudCLI / NextChat / AnythingLLM remain pattern donors rather than drop-in replacements**.

The most important update since the prior report: **`assistant-ui`** has matured into a serious React-only competitor to CopilotKit for the chat-layer specifically (Radix-style primitives, ExternalStoreRuntime, message branching, edit/retry, dictation). It is now the single most attractive option if the team wants to replace only the chat surface while preserving Vibe Kanban's existing executor adapters, normalization pipeline, and JSON Patch streaming. **CopilotKit v1.50** (GraphQL removed, `useInterrupt` for HITL, dynamic tool availability) hardens the AG-UI route. **AG-UI's event vocabulary has grown to ~25 event types** (from ~16 originally) — including a full `Reasoning*` family and `ActivityDelta` — closing most gaps versus VK's normalized entry model. **AionUi crossed 22.6k stars / 4,400+ commits** and rebuilt its ACP layer as a modular `ProcessAcpClient`, making a fork more tractable than it was six months ago.

Recommendation: **layered migration over a single jump.** Stage 1 — replace the rendering layer with `assistant-ui` (preserve current backend, ports approval/diff/todo cards as Radix slots). Stage 2 — wrap the existing Rust event stream behind an AG-UI-compatible SSE endpoint and adopt `useCopilotChat` headless if/when generative UI, A2UI widgets, or shared state become first-class needs. Defer any AionUi fork unless the team also abandons Rust — it is a heavier surgery with weaker insulation between executor and UI.

## Currency check (since the prior report)

### CopilotKit + AG-UI

- **CopilotKit v1.50** (late 2025 / early 2026) removed GraphQL entirely, introduced `useInterrupt` for HITL UI rendering, and added dynamic `available: "enabled" | "disabled"` flags to tools so the LLM can be reconfigured mid-conversation without unmounting hooks. Documented at https://www.copilotkit.ai/blog/copilotkit-v1-50-release-announcement-whats-new-for-agentic-ui-builders. citeturn1view0
- **AG-UI event vocabulary expanded** from the originally documented 16 to 24-25 events. The current canonical list (https://docs.ag-ui.com/concepts/events) covers: `RunStarted/Finished/Error`, `StepStarted/Finished`, `TextMessageStart/Content/End/Chunk`, `ToolCallStart/Args/End/Result/Chunk`, `StateSnapshot/Delta`, `MessagesSnapshot`, `ActivitySnapshot/Delta`, the full `Reasoning*` family (`ReasoningStart/End`, `ReasoningMessageStart/Content/End/Chunk`, `ReasoningEncryptedValue`), and `Raw/Custom`. The older `THINKING_*` events are now deprecated. citeturn0view2
- **Adoption breadth**: AG-UI is now backed by Google, LangChain, AWS, Microsoft, Mastra, and PydanticAI; Oracle has aligned its Open Agent Specification with AG-UI for stream interaction and Google's A2UI for declarative UI surfaces — making AG-UI the de-facto frontend protocol for non-OpenAI ecosystems. citeturn1view0

### AionUi

- 22.6k stars, 1.9k forks, 4,400+ commits as of April 2026 — momentum is high. The ACP layer was rewritten as a single-owner `ProcessAcpClient` with a modular protocol layer, which means a fork no longer has to inherit a tangled IPC mesh. https://github.com/iOfficeAI/AionUi.
- Apache-2.0 unchanged; multi-CLI auto-detection now covers Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code, Goose CLI, Auggie. ACP is JSON-RPC 2.0 over stdio — meaning each executor is conceptually similar to a VK `Executor` impl plus a normalize_logs module.
- A community fork at `mariusgavrila/aionui` exists, but no signs of active divergence — the canonical repo is the right starting point.

### LibreChat

- v0.8.5 (April 2026) shipped a redesigned sidebar, overhauled tool-call UI with grouping and richer output rendering. v0.8.3 added programmatic tool calling UI and on-demand MCP loading. v0.8.4 hardened MCP reconnection and OAuth. The 2026 roadmap targets an Admin Panel, Agent Skills, and "interactive workflows" (HITL). https://www.librechat.ai/changelog. Mobile remains responsive but not a focus area.

### CloudCLI (Claude Code UI)

- Now 8.5k+ stars, $7/mo hosted version at cloudcli.ai. Still AGPL-3.0-or-later — the licensing concern flagged in the prior report is unchanged. Strongest mobile shell story available, with PWA-grade responsive design and integrated terminal. https://github.com/siteboon/claudecodeui.

### LangChain Agent Chat UI

- `useStream` semantics, branch switching, and HITL approval workflows continue to be reference-grade. No major architectural shifts. Still LangGraph-coupled.

## Missing alternatives (newly evaluated)

### assistant-ui — **strong new contender**

A Radix-style React primitive library focused entirely on chat. https://github.com/assistant-ui/assistant-ui. Production-ready out of the box: streaming, auto-scroll, retries, attachments, markdown, code highlighting, dictation, keyboard shortcuts, accessibility. **Three runtime shapes** matter for VK: `LocalRuntime` (manages chat state internally), `ExternalStoreRuntime` (you own state — feeds VK's existing derived rows directly), and `AssistantTransport` (define standard `add-message` / `add-tool-result` commands; backend returns a stream of state snapshots). Branching is automatic via `BranchPickerPrimitive`; `onEdit` enables edit-and-rerun. https://www.assistant-ui.com/docs/runtimes/custom/external-store. **Verdict: best fit if the goal is "swap the chat layer only".**

### Vercel AI SDK UI + AI Elements

`useChat` plus 20+ pre-built React components ("AI Elements") tuned for AI streaming (the `MessageResponse` component does incremental markdown without re-parsing). AI SDK v6 (Dec 2025) introduces an `Agent` abstraction with type-safe streaming UI. https://ai-sdk.dev. **Limitation for VK**: `useChat` assumes Vercel AI's transport (`/api/chat` SSE in their format). Bridging VK's Rust backend to it requires re-emitting the AI SDK's data stream protocol — close to porting to AG-UI in cost, but with less event vocabulary for tool calls / approvals / reasoning.

### Mastra Studio

A TS agent framework with a built-in playground UI (workflow graph visualization, observability traces, dynamic model switching, threads). https://mastra.ai. **Not a chat shell** — the Playground is for building/debugging agents, not embedding into a product. Useful as a backend-orchestration alternative if the Rust→TS rewrite happens, but its UI is not a substitute for VK's session chat.

### deep-chat

A web component (`<deep-chat>`) wrapping a fully customizable chat. v2.4.0 added `scrollButton`, `hiddenMessages`, `upwardsMode`, `browserStorage` for `inputText` and `scrollHeight`. Works through any framework. https://github.com/OvidijusParsiunas/deep-chat. **Limitation**: oriented at chatbot embedding, not multi-turn agent transcripts with tool cards / diff viewers / approval cards. Skip for VK.

### Spot checks

- **Rivet (Ironclad)** — visual node-graph builder for prompt chains; not a chat shell.
- **Khoj** — strong PWA + Android native app with multimodal (voice, image gen, research mode), but tightly coupled to its own RAG/agent backend; **Khoj Cloud is being deprecated April 15, 2026** (self-hosting only). Useful pattern donor for mobile UX, not a base.
- **OpenWebUI** — feature-rich (folders, projects, sharing, MCP, RAG); no clean "chat-only" extraction path. The chat surface is deeply intertwined with admin / RBAC / RAG pipelines.

## Concrete migration paths

### Path A — VK → CopilotKit + AG-UI (full architectural alignment)

**Goal**: replace the WebSocket-JSON-Patch transport with AG-UI SSE and adopt `useCopilotChat` (or `useAgent`) on the React side. Keep Rust executors; replace only the streaming protocol and rendering layer.

**Mapping current VK → AG-UI**:

| VK concept | AG-UI equivalent |
|---|---|
| `streamJsonPatchEntries` (WS + RFC 6902) | SSE stream of typed events |
| `NormalizedEntry { entry_type: user_message }` | `TextMessageStart/Content/End` (role=user) |
| `entry_type: assistant_message` | `TextMessageStart/Content/End` (role=assistant) |
| `entry_type: thinking` | `ReasoningMessageStart/Content/End` |
| `entry_type: tool_use` (status: pending/success/failed) | `ToolCallStart` → `ToolCallArgs` → `ToolCallEnd` → `ToolCallResult` |
| `entry_type: user_feedback { denied_tool }` | `ToolCallResult` with rejection + `Custom` event for denial reason |
| `entry_type: token_usage_info` | `ActivityDelta` (or `Custom`) carrying token counters |
| `entry_type: next_action` / `loading` / `system_message` | `StepStarted/StepFinished` + `Custom` |
| `entry_type: user_answered_questions` | `ToolCallResult` for an interrupt-style approval/question flow |
| Container/process lifecycle | `RunStarted` / `RunFinished` / `RunError` |
| Diff payload (`FileChange`) | tool-call result payload + custom artifact viewer |

**Step-by-step**:

<Steps>
<Steps>
<Step title="Add SSE endpoint emitting AG-UI events">
Build a `/api/agent-ui/{attempt_id}` route in `crates/server` that consumes the existing `MsgStore` and emits AG-UI events. Reuse normalization output; map `NormalizedEntryType` variants to AG-UI events using the table above. Keep WS in parallel during cutover.
</Step>
<Step title="Adopt CopilotKit on the frontend">
Install `@copilotkit/react-core` + `@copilotkit/react-ui`. Wrap the workspace chat in `<CopilotKit agent="vibe-kanban-agent" runtimeUrl=...>`. For full visual control use `useCopilotChat` (headless) and rebuild the existing transcript components on top of returned `messages`.
</Step>
<Step title="Port custom cards">
Approval cards → `useInterrupt` (custom UI for HITL prompts). Diff viewer → tool-call result renderer keyed on `tool_name`. Todo list → custom render via `renderToolCall` for the planning tool. Context gauge → fed by `ActivityDelta` emitting `{ total_tokens, context_window }`.
</Step>
<Step title="Cut over and remove WS path">
Once parity is verified (entry counts, scroll restoration, branching), retire `streamJsonPatchEntries.ts`, `applyUpsertPatch`, and the Immer pipeline. The 5-stage derivation pipeline collapses to ~2 stages because AG-UI events arrive pre-typed.
</Step>
</Steps>
</Steps>

**Effort**: 6-10 engineer-weeks. **Biggest risk**: AG-UI's `Reasoning*` events do not currently carry a `summary` mode flag — VK's "summary | steps | native" thinking taxonomy must live in app-level metadata.

### Path B — VK → AionUi fork (productized shell)

**Goal**: abandon VK's frontend entirely; fork AionUi, strip the desktop-app surface, and rewire its session list / project tree to VK's task-attempt model.

**Strip**: Electron desktop shell (if running purely web), built-in Gemini agent integration, AionUi's settings panels.

**Keep**: ACP `ProcessAcpClient`, multi-agent session view, file/diff/PDF/Office preview, MCP central management, conversation persistence.

**Adapter comparison**:

| Concern | VK Executor trait | AionUi ACP adapter |
|---|---|---|
| Process lifecycle | `spawn`, `pre_exec`, `post_exec` per executor | ACP launches subprocess, exchanges JSON-RPC over stdio |
| Output normalization | `normalize_logs.rs` per executor → `NormalizedEntry[]` | ACP defines unified message/tool/state envelopes; per-CLI adapter emits ACP events directly |
| Tool approvals | VK approval entry + UI card | ACP `permission_request` / `permission_response` JSON-RPC methods |
| Resume | VK reads stored `MsgStore` | ACP `session/load` |

**Step-by-step**:

<Steps>
<Steps>
<Step title="Fork AionUi at a known good tag">
Create a downstream branch. Apache-2.0 is permissive; preserve NOTICE.
</Step>
<Step title="Replace project / task model">
Map VK's `Project → Task → TaskAttempt` to AionUi's project/session/conversation model. Keep VK's SQLx schema; write a thin TS service that exposes it via REST to the AionUi frontend.
</Step>
<Step title="Reuse ACP for executors">
Drop VK's bespoke Rust executor adapters in favor of ACP-compatible adapters (claude-agent-acp, codex-acp). For executors without official ACP adapters, write thin shims (existing `normalize_logs` modules become ACP event emitters).
</Step>
<Step title="Re-skin and re-brand">
AionUi's UI is competent but generic. Port VK's design tokens (Tailwind config, shadcn theme) and session-chat-specific affordances (approval gauges, kanban-aware breadcrumbs).
</Step>
</Steps>
</Steps>

**Effort**: 12-20 engineer-weeks; effectively a rewrite at the boundary. **Implication**: this only makes sense if the Rust→TS migration also happens (the reason to fork AionUi is to skip rewriting both backend and frontend).

### Path C — VK → assistant-ui (chat-layer-only swap, lowest risk)

**Goal**: keep the entire Rust backend, the normalized entry pipeline, and the JSON-Patch WS transport. Replace the React rendering layer (`ConversationListContainer`, `DisplayConversationEntry`, virtualization) with assistant-ui primitives backed by `ExternalStoreRuntime`.

**Mapping**:

| VK concept | assistant-ui equivalent |
|---|---|
| `streamJsonPatchEntries` controller | unchanged — feeds the external store |
| `deriveConversationEntries` | unchanged — output is the message[] for the runtime |
| TanStack Virtual list | replaced by `ThreadPrimitive.Viewport` / `MessagesPrimitive` |
| Edit-and-resend | `onEdit` adapter callback → existing rerun mutation |
| Branching (if added) | automatic via `BranchPickerPrimitive` |
| Approval card | custom `MessagePartPrimitive` for `tool_use` entries with status=pending |
| Diff viewer | custom `MessagePartPrimitive` keyed on `action_type === "edit"` |
| Todo list | custom `MessagePartPrimitive` with `todo` action type |

**Step-by-step**:

<Steps>
<Steps>
<Step title="Adopt the runtime">
Install `@assistant-ui/react`. Wrap workspace chat in `<AssistantRuntimeProvider runtime={vkRuntime}>` where `vkRuntime` is built from `useExternalStoreRuntime({ messages, isRunning, onNew, onEdit, onCancel })`.
</Step>
<Step title="Map normalized entries to messages">
Adapt `NormalizedEntry[]` → assistant-ui `ThreadMessage[]`: `user_message` → role=user, `assistant_message`/`thinking` → role=assistant with content parts, `tool_use` → tool-call message part, `error_message` → custom system part. Keep VK's normalization stage; add a thin shim.
</Step>
<Step title="Rebuild surface from primitives">
Compose `Thread`, `Composer`, `ActionBar`, `MessagePartPrimitive`. Port the existing styling. Keep the existing Tailwind tokens.
</Step>
<Step title="Keep custom components for VK-specific UX">
Approval card, diff viewer, todo list, context gauge: each becomes a `MessagePartPrimitive.Custom`-rendered component selected by `entry_type`.
</Step>
<Step title="Get virtualization for free">
assistant-ui uses an internal viewport with auto-scroll heuristics. The TanStack Virtual layer (and the related VIB-33 epic bugs) is removed. This alone may justify the migration.
</Step>
</Steps>
</Steps>

**Effort**: 3-5 engineer-weeks. **Lowest blast radius**; protects all Rust investment; addresses the immediate fragility cited in VIB-33.

## AG-UI protocol gap analysis vs VK

<Check>
**Covered well**: streaming text (Text*), tool calls (Tool*), reasoning (Reasoning*), state diffs (StateDelta uses RFC 6902 JSON Patch — same wire format VK already uses), run lifecycle (Run*/Step*).
</Check>

<Warning>
**Gaps that need a `Custom` event or app-side metadata**:
- **VK `next_action`** (failed, `execution_processes`, `needs_setup`) — orchestration semantic with no native AG-UI equivalent.
- **VK `user_feedback { denied_tool }`** — AG-UI lacks a first-class denial event; piggyback on `ToolCallResult` with status/rejection.
- **VK `token_usage_info`** — AG-UI has no canonical usage event; emit via `ActivityDelta` or `Custom`.
- **VK `user_answered_questions`** — AG-UI has interrupts (CopilotKit `useInterrupt`), but the question/answer payload format is app-defined.
- **VK approval/permission flow** — neither AG-UI nor ACP standardize permission tiers (read/edit/exec). ACP has `permission_request`/`permission_response`; AG-UI typically uses interrupts. For Claude Code/Codex-style permission gates, ACP is closer to native than AG-UI.
- **Reasoning summary modes** (`off | summary | steps | native`) — must be enforced at app layer; AG-UI emits raw reasoning events.
</Warning>

## Mobile UX comparison

| Project | Mobile story | Champion for |
|---|---|---|
| CloudCLI | Responsive design, integrated terminal, file/git explorer, plugin tabs | **Strongest overall** (but AGPL) |
| Khoj | Native Android app + PWA + WhatsApp; multimodal voice/image | Best multimodal mobile |
| AionUi | WebUI accessible from phone over LAN | Good but desktop-first |
| NextChat | PWA-first, minimal first paint | Best lightweight PWA |
| LibreChat | Responsive web, no mobile-specific work | Average |
| assistant-ui | Mobile-aware primitives, touch-friendly composer, dictation built in | Best for custom mobile UX inside React |
| CopilotKit | Inherits whatever you build; not opinionated | Neutral |

**Verdict**: for a mobile-grade VK without licensing pain, the practical answer is **assistant-ui (composer + dictation + touch primitives) + a CloudCLI-inspired layout (sidecar terminal sheet, fullscreen artifact viewer, bottom composer)**. CloudCLI's pattern is best-in-class but its AGPL forces source release if hosted as a service.

## Mid-turn user input support (VIB-48)

| Project | Mid-turn input model |
|---|---|
| CopilotKit + AG-UI | **Native via `useInterrupt` / `Command(resume=...)`** — agent pauses on `__interrupt__`, frontend renders custom UI, user response resumes the run. https://docs.copilotkit.ai/langgraph/human-in-the-loop/interrupt-flow |
| LangChain Agent Chat UI | **Native** — `useStream` exposes `interrupt`, `resume`, branch/fork; mature reference. |
| assistant-ui | Supports edit-and-rerun and tool-call result interception via `ExternalStoreAdapter` — true mid-turn injection requires the backend to honor it (not a UI-only concern). |
| ACP / AionUi | ACP supports `permission_request` mid-run; arbitrary user text injection mid-turn is not a first-class ACP method. |
| Vercel AI SDK | Cancel/retry; mid-turn interrupts require custom server logic. |
| LibreChat | Cancel + edit-prior; **no first-class mid-turn input**. |
| NextChat / deep-chat / Khoj | Queue-on-active-stream, not true mid-turn injection. |

**Verdict**: only the **CopilotKit/AG-UI** and **LangChain `useStream`** stacks treat mid-turn input as a protocol-level concept. If VIB-48 is non-negotiable, that pushes Path A (CopilotKit) over Path C (assistant-ui), unless the team is willing to invent its own interrupt protocol on top of assistant-ui's transport.

## Updated strategic verdict

The prior report's two-track recommendation (AionUi fork vs CopilotKit+AG-UI build) still holds, but **`assistant-ui` opens a third, lower-risk track** that the prior report did not consider: **swap the rendering layer only**. This is now the recommended **first move**, with CopilotKit+AG-UI as the **second move** if/when Vibe Kanban needs first-class mid-turn interrupts, generative UI, or A2UI declarative widgets.

Concretely:

- **If TS rewrite is off the table for now**: Path C (assistant-ui). 3-5 weeks. Eliminates the TanStack Virtual class of bugs, gives branching/edit/dictation/touch primitives for free, preserves all Rust executor investment. Strongly recommended as the immediate move.
- **If the team commits to TS rewrite + first-class mid-turn HITL**: Path A (CopilotKit + AG-UI SSE). 6-10 weeks for the chat layer; the backend rewrite is independent and additional. AG-UI's `Reasoning*`/`ActivityDelta` families now cover ~85% of VK's normalized entry vocabulary; the rest fits in `Custom` events.
- **Path B (AionUi fork)** is the heaviest lift and is only worth it if the team also wants to inherit a multi-agent project shell, file preview, and ACP integration as a package — i.e., if VK becomes more of a desktop cowork app than a kanban-driven agent runner. Defer.

## Implementation effort summary

| Path | Backend changes | Frontend changes | Effort | Risk | Removes VIB-33 fragility? |
|---|---|---|---|---|---|
| C — assistant-ui | None | Replace ConversationList + virtualization; keep derivation pipeline | **3-5 weeks** | Low | Yes |
| A — CopilotKit + AG-UI | New SSE endpoint emitting AG-UI events | Replace WS transport, swap to `useCopilotChat` headless or full UI, port cards | **6-10 weeks** | Medium | Yes; also unlocks mid-turn HITL |
| B — AionUi fork | Replace executor host with ACP adapters; map data model | Re-skin AionUi, rewire to VK schema | **12-20 weeks** | High | Yes; also rewrites everything else |

## Sources

- CopilotKit v1.50: https://www.copilotkit.ai/blog/copilotkit-v1-50-release-announcement-whats-new-for-agentic-ui-builders
- CopilotKit headless UI: https://docs.copilotkit.ai/premium/headless-ui
- CopilotKit interrupts: https://docs.copilotkit.ai/langgraph/human-in-the-loop/interrupt-flow
- AG-UI events: https://docs.ag-ui.com/concepts/events
- AG-UI protocol repo: https://github.com/ag-ui-protocol/ag-ui
- assistant-ui: https://github.com/assistant-ui/assistant-ui
- assistant-ui ExternalStoreRuntime: https://www.assistant-ui.com/docs/runtimes/custom/external-store
- assistant-ui branching: https://www.assistant-ui.com/docs/guides/Branching
- Vercel AI SDK 6: https://vercel.com/blog/ai-sdk-6
- Vercel AI Elements: https://vercel.com/academy/ai-sdk/ai-elements
- AionUi: https://github.com/iOfficeAI/AionUi
- AionUi ACP setup: https://github.com/iOfficeAI/AionUi/wiki/ACP-Setup
- Agent Client Protocol: https://agentclientprotocol.com/get-started/introduction
- Mastra: https://github.com/mastra-ai/mastra
- LibreChat changelog: https://www.librechat.ai/changelog
- LibreChat 2026 roadmap: https://www.librechat.ai/blog/2026-02-18_2026_roadmap
- CloudCLI / Claude Code UI: https://github.com/siteboon/claudecodeui
- deep-chat: https://github.com/OvidijusParsiunas/deep-chat
- Khoj: https://github.com/khoj-ai/khoj
- Open WebUI: https://github.com/open-webui/open-webui
- Rivet: https://github.com/Ironclad/rivet
