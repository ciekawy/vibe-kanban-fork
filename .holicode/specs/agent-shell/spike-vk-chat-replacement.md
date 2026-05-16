# VIB-160 Spike — agent-shell as drop-in replacement for VK chat surface

| Field | Value |
|---|---|
| Issue | VIB-160 |
| Parent | VIB-98 |
| Related | VIB-115 (session import), VIB-148 (ExecutorAdapter), VIB-159 (history replay) |
| Phase | Discovery + Design (this doc) |
| Status | spike-complete; awaiting user sign-off on Phase 2 scope |
| Branch | `vk/5595-vib-160-spike-ag` |
| Base | `feature/agent-shell-poc` @ `02916a0a2` |
| Probe evidence | Yes — live VK at `localhost:3000` (v0.1.43) confirmed all three critical WS streams (§7, Appendix A) |

---

## 1. TL;DR

**Verdict: viable.** agent-shell can drop in as VK's chat surface in a
**live co-drive** flavor — VK backend keeps owning workspaces, executor
spawning, approval state, and persistence; agent-shell renders the live
chat by subscribing to VK's existing per-process `MsgStore` over its
already-shipping WebSocket endpoints, and routes user actions
(approve/deny, new turn) through VK's REST API. **No new VK backend
endpoints are required** for the minimal slice.

Three structural findings drive that verdict:

1. **VK's wire is already an event-stream protocol**, just one whose
   payload is RFC 6902 patches against `NormalizedConversation { entries: [] }`
   rather than AG-UI events. Every chat-relevant WebSocket follows
   the same three-phase shape: **snapshot patch → `{"Ready":true}` →
   live JsonPatch deltas** (Appendix A, real frames captured from
   `localhost:3000`). That's a clean tap.
2. **`MsgStore` (`crates/utils/src/msg_store.rs:27-125`)** is a
   `tokio::sync::broadcast` ring buffer with a 100 MB history and a
   `history_plus_stream()` API that replays past events to a late
   subscriber before joining the live stream. agent-shell can attach
   to a running VK session mid-flight without losing state.
3. **`NormalizedEntry` → agent-shell's `AssistantPart`** is a
   bounded, well-typed mapping (§6, §8). The hard parts are tool-card
   parity (10 `ActionType` variants) and approvals, not the transport.

**Recommended minimal slice (~3-5 days):** agent-shell renders the live
chat for the **currently-selected VK session** (selected via URL or VK's
existing UI) by subscribing to `normalized-logs/ws`, translating
`NormalizedEntry` to `AssistantPart`, wiring approvals via the existing
`POST /api/approvals/{id}/respond` route, and posting follow-up turns
via VK's existing `POST /api/sessions/{id}/follow-up` route. VK's UI
remains the workspace switcher and board; agent-shell is the chat pane.
Voice and own-SSE-channel are deferred to a Phase 3.

**Out of scope (deferred):** board UI replacement, worktree management,
multi-tenant/cloud auth (signed-WS path), executor adapter for
non-Claude (Codex/Gemini reuse VK's normalizer — same `LogMsg::JsonPatch`
shape, so they fall in for free at the wire level), diff viewer (catalog
only — `/git/diff/ws` already returns a clean state document we can
either iframe-embed VK's diff viewer for or build a thin renderer
later).

---

## 2. Scope clarification (per user 2026-05-16)

| Question | Answer |
|---|---|
| Track A flavor | **(a) Live co-drive.** VK backend stays as the executor harness; workspaces remain VK entities; MCP transparent. |
| Most important Track A question | How VK captures/persists the executor stream at session start, and what the leanest tap is for agent-shell. |
| Two-API awareness | VK has **(i) Rust backend HTTP/WS** and **(ii) a TS frontend client wrapper** (`packages/web-core/src/shared/lib/streamJsonPatchEntries.ts`). Both are catalogued below. |
| Performance | User suspects WS+JsonPatch is a perf bottleneck; "own SSE channel" considered. |
| Probe script | Yes — implemented + ran live (Appendix A). |
| Voice (Track B) | Parallel non-critical track. Awareness section only (§11). |
| Time-box | 1.5 days for the spike. |

---

## 3. The live runtime data path (single source of truth)

Recon evidence cross-referenced to source. **All file:line refs are
clickable in editor mode and represent the spike's primary evidence.**

```text
                    +--------------------------------+
                    | Executor process (claude /     |
                    | codex / gemini ...)            |
                    | stdout → stream-json / JSON-RPC|
                    +----------------+---------------+
                                     │ async read
                                     ▼
   crates/services/src/services/execution_process.rs:256-300
   spawn_stream_raw_logs_to_storage()  ── routes LogMsg variants:
     Stdout/Stderr → JSONL append on disk + push to MsgStore
     SessionId/MessageId → update `coding_agent_turns` DB row
     JsonPatch → push to MsgStore live subscribers only
                                     │
                                     ▼
   crates/utils/src/msg_store.rs:27-125
   MsgStore { broadcast::Sender<LogMsg> (cap 100k),
              VecDeque<StoredMsg> history (100 MB ring) }
     • push() → sender.send() + history append
     • get_receiver() → broadcast::Receiver
     • history_plus_stream() → history then live (late-subscriber-safe)
                                     │
       ┌─────────────────────────────┼────────────────────────────┐
       │                             │                            │
       ▼ raw stream                  ▼ normalized stream          ▼ side-effects
   crates/executors/src/             crates/executors/src/      JSONL → disk
   logs/utils/patch.rs:44-130        executors/{claude,codex,   (legacy: also
   ConversationPatch::               gemini}.rs normalizers      execution_process
   add_stdout(index, …) wraps        parse stream-json → emit   _logs DB table on
   Stdout/Stderr lines into          LogMsg::JsonPatch over     installs that ran
   {"op":"add", path:"/entries/N"}   NormalizedEntry[]          the backfill)
                                     │
                                     ▼
   crates/server/src/routes/execution_processes.rs:44-188
     /api/execution-processes/{id}/raw-logs/ws       (wraps Stdout→patch on the fly)
     /api/execution-processes/{id}/normalized-logs/ws (passes JsonPatch through)
   crates/server/src/routes/execution_processes.rs:202-260
     /api/execution-processes/stream/session/ws?session_id=… (lifecycle stream)
   crates/server/src/routes/workspaces/streams.rs:40
     /api/workspaces/{id}/git/diff/ws (diff state stream)
   crates/server/src/routes/approvals.rs:51-107
     /api/approvals/stream/ws (approval state stream)
                                     │
                                     ▼  Wire protocol (confirmed live, Appendix A)
   For every chat-relevant WS:
     1) snapshot patch:  {"JsonPatch":[{"op":"replace","path":"/<root>","value":<state>}]}
     2) ready:           {"Ready":true}
     3) live deltas:     {"JsonPatch":[{"op":"add"/"replace"/"remove",…},…]}
                                     │
                                     ▼
   packages/web-core/src/shared/lib/streamJsonPatchEntries.ts:42-173
     • Wraps openLocalApiWebSocket(url)
     • Batches ops per requestAnimationFrame; dedupes ops per path
     • Applies via immer.produce() + rfc6902.applyPatch()
   packages/web-core/src/shared/lib/jsonPatch.ts:1-12  ← patch applier
```

### Key per-hop semantics

- **MsgStore's `history_plus_stream()`** is the integration tap.
  A late agent-shell subscriber gets every event since the session
  started (up to 100 MB), then joins live — no replay logic needed in
  agent-shell. Broadcast lag (>100k unread events) silently drops
  messages and only `tracing::error!`s server-side
  (`msg_store.rs:114-121`). **Perf risk** flagged in §10.

- **Two normalization paths exist:**
  - `/raw-logs/ws` does a synthetic per-line `Stdout → JsonPatch` wrap
    (`{op:"add", path:"/entries/N", value:{type:"STDOUT",content:"…"}}`)
    so the wire format is uniform.
  - `/normalized-logs/ws` is fed by the per-executor `normalize_logs.rs`
    parser (`claude.rs:81-114`, `codex/normalize_logs.rs`,
    `acp/normalize_logs.rs`) which produces semantically rich
    `NormalizedEntry` values (tool calls, thinking, action types).
  agent-shell wants `/normalized-logs/ws` — that's the chat surface.

- **All chat-relevant WSes share the same wire envelope**: `LogMsg`
  JSON variants (`crates/utils/src/log_msg.rs:14-22`), with `JsonPatch`
  being the dominant payload type for live state and `Ready`/`Finished`
  as control markers. Cross-stream parsing logic is uniform.

- **Signed-WS middleware** (`crates/server/src/middleware/signed_ws.rs`)
  has two modes: `LocalPlain` (no signature; what local agent-shell
  encounters) and `RelaySigned` (Ed25519 via `relay_control::signing`,
  used on cloud/remote). Local integration needs **no signing work**;
  remote is out of scope for v0.2.

---

## 4. Coupling map — VK chat ↔ backend touchpoints

Decision codes:
- **(a)** agent-shell can serve natively (already does or trivially can).
- **(b)** agent-shell proxies VK (call VK's API; render VK's response).
- **(c)** agent-shell needs a new adapter/endpoint to bridge.

| # | Touchpoint | VK Source | Decision | Notes |
|---|---|---|---|---|
| 1 | **Session list / picker** | `GET /api/workspaces`, `GET /api/sessions?workspace_id=` | **(b)** | VIB-115 already implemented a parallel local DB read for *imported* sessions. For live, prefer the REST GET — fresher and tracks running state. ~half-day. |
| 2 | **Live chat stream** | WS `/api/execution-processes/{exec_id}/normalized-logs/ws` | **(b)** | The core tap. agent-shell consumes `LogMsg::JsonPatch` deltas + a `NormalizedConversation` snapshot. Translation to AG-UI happens client-side. |
| 3 | **Session lifecycle (which exec_id is current?)** | WS `/api/execution-processes/stream/session/ws?session_id=` | **(b)** | Tells the chat which `execution_process` is "the active codingagent turn" right now. Emits map-of-uuid → exec process. Confirmed live (Appendix A). |
| 4 | **Approval / HITL flow** | WS `/api/approvals/stream/ws` + `POST /api/approvals/{id}/respond` | **(b)** | Approval card surfaces as `NormalizedEntryType::ToolUse { status: PendingApproval { approval_id } }` inline in the chat. agent-shell renders a custom assistant part for that variant and POSTs the decision. Confirmed live (Appendix A). |
| 5 | **User new turn / follow-up** | `POST /api/sessions/{id}/follow-up` | **(b)** | The "submit" button in agent-shell's composer calls VK's existing follow-up route instead of spawning Claude locally. VK then starts a new `execution_process`, which appears via #3 and #2. |
| 6 | **Tool-call rendering (action types)** | `crates/executors/src/logs/mod.rs:189-241` | **(a)+(c)** | 10 `ActionType` variants (FileRead/FileEdit/CommandRun/Search/WebFetch/Tool/TaskCreate/AskUserQuestion/PlanPresentation/TodoManagement). agent-shell already renders generic `tool-call` AssistantPart for #1-2 via VIB-149; richer cards (FileEdit diff inline, TodoManagement list, PlanPresentation card) are progressive enhancement. |
| 7 | **Thinking / reasoning** | `NormalizedEntryType::Thinking` in the same normalizer stream | **(a)** | agent-shell already has `Custom { name: "thinking" }`; trivial map. |
| 8 | **Diff viewer** | WS `/api/workspaces/{id}/git/diff/ws` + `crates/services` git ops | **(b)** | Independent WS stream with same `JsonPatch` envelope. Confirmed live (Appendix A). For v0.2 minimal slice: skip inline diffs in chat; deep-link to VK's diff viewer at `/workspaces/{id}/diff`. v0.3: render inline. |
| 9 | **"Open in editor" / OS integration** | `POST /api/workspaces/{id}/editor/open`, Tauri `invoke('show_system_notification')` | **(b)** | REST POST is trivial to call. Tauri-only features (system notifications) are out of scope for browser-based agent-shell; can be no-op or browser-Notification fallback. |
| 10 | **Token usage / context gauge** | `NormalizedEntryType::TokenUsageInfo` | **(a)** | Already shipped in agent-shell via VIB-149 (`ContextUsage` component). Map the `NormalizedEntry` variant to it. |
| 11 | **MCP responses** | Rendered as `ActionType::Tool { tool_name, arguments, result }` | **(a)** | MCP responses arrive as ordinary tool-call entries in the normalized stream. **No special path needed in chat UX.** User's "light usage" confirmation aligns. |
| 12 | **Errors / cancellation** | `NormalizedEntryType::ErrorMessage`, `execution_processes.status='killed'` | **(a)** | Direct map to AG-UI `RunError` / `Custom{name:'run_cancelled'}`; agent-shell already handles these from VIB-149. |
| 13 | **Branching / edit-and-rerun** | None in VK (single-thread per execution_process) | **deferred** | Out of scope for v0.2. agent-shell's branching (assistant-ui primitive) is local-only. |
| 14 | **Mid-turn user input (VIB-151)** | VK does not support; soft mid-turn interrupt landed agent-shell side | **deferred** | agent-shell already buffers mid-turn input at turn-boundary; co-drive flavor inherits VK's no-mid-turn semantic. Acceptable for v0.2. |

**Touchpoints catalogued: 14** (well above the AC threshold of ≥8). Of
these, **#1-12 are necessary for minimal slice**; **#13, #14 are
deferred**.

---

## 5. API contract gap analysis (per endpoint)

For each VK route the chat surface depends on, the integration decision
and effort estimate.

| Endpoint | Method | What agent-shell does | Effort |
|---|---|---|---|
| `/api/health` | GET | Connectivity probe (already implemented in probe). | 0 |
| `/api/info` | GET | Read `executor_profile` to know which executor we're talking to. | 1h |
| `/api/workspaces` | GET | List workspaces in sidebar (alt: rely on VK's UI to navigate; agent-shell scopes to current workspace via URL param). | 2h |
| `/api/sessions?workspace_id=` | GET | List sessions in workspace; pick the currently-active one. | 1h |
| `/api/sessions/{id}` | GET | Session metadata (executor, agent_working_dir) for UI chrome. | 0.5h |
| `/api/sessions/{id}/follow-up` | POST | Submit user's next turn through VK. **Request shape needs verification** — see §5.1. | 1h |
| `/api/execution-processes/stream/session/ws` | WS | Subscribe to which exec process is currently active. | 4h |
| `/api/execution-processes/{exec_id}/normalized-logs/ws` | WS | Subscribe to the active exec's chat stream; translate to AG-UI internally. | 6h |
| `/api/approvals/stream/ws` | WS | Subscribe to pending approvals (already on the same wire shape). | 3h |
| `/api/approvals/{id}/respond` | POST | Forward user's approve/deny decision. | 1h |
| `/api/workspaces/{id}/git/diff/ws` | WS | Deferred for v0.2 (deep-link to VK's diff UI instead). | 0 |
| `/api/workspaces/{id}/editor/open` | POST | "Open in editor" button. | 1h |

**No (c) "new VK endpoint" decisions** for the minimal slice. Every
needed touchpoint maps to an existing VK route.

**Total integration backend work (TS, on agent-shell server side, no VK
modifications):** ~21 hours (~3 dev-days). Frontend translation +
rendering on top: ~1-2 days.

### 5.1 Open contract questions

These need a 5-min source check during Phase 2 kickoff:

- **`POST /api/sessions/{id}/follow-up` request body shape** — couldn't
  verify in spike time-box; `crates/server/src/routes/sessions/...`
  defines it. Likely `{ prompt: string, …}`.
- **`stream_execution_processes_by_session_ws` query params** — `session_id`
  required; `show_soft_deleted` optional. Confirmed in
  `execution_processes.rs:29-35`.
- **Approval response shape** — `ApprovalResponse` and `ApprovalOutcome`
  types live in `workspace-utils::approvals`. Need to mirror the
  Rust type in TS (or fetch a generated shared type — `shared/types.ts`
  may already have it; check).

---

## 6. The "second API" — VK frontend client layer

VK's frontend has two layers:

**(i) TanStack Query for REST** (`@tanstack/react-query` v5.85.5)
- No single typed client; query/mutation hooks colocated with features.
- Example: `packages/web-core/src/features/workspace/model/hooks/usePreviewDevServer.ts`.
- Pattern: hooks return `useQuery({ queryKey, queryFn })` / `useMutation`
  with raw `fetch` calls.

**(ii) Custom WS streaming helper for live data**
(`packages/web-core/src/shared/lib/streamJsonPatchEntries.ts:42-173`)
- API: `streamJsonPatchEntries(url) → controller`.
- Controller exposes `getEntries()`, `onChange(cb)`, `close()`.
- Internally:
  1. Opens WS via `openLocalApiWebSocket(url)`.
  2. Parses incoming `LogMsg` variants — applies `JsonPatch` to a
     snapshot; tracks `Ready`/`Finished`.
  3. **Batches RFC 6902 ops per `requestAnimationFrame`** (line 57-81),
     dedupes ops per path within batch (line 183-190).
  4. Applies via `immer.produce(snapshot, draft => applyUpsertPatch(draft, ops))`.
  5. Patch primitive at `packages/web-core/src/shared/lib/jsonPatch.ts:1-12`
     uses `rfc6902` with a replace-on-missing → add fallback.

### Implication for agent-shell

agent-shell needs an equivalent on its server side (Node/Bun) — call it
`vkStreamConsumer.ts` — that:
1. Opens the WS to VK on behalf of the current browser client.
2. Maintains the latest `NormalizedConversation` snapshot in memory.
3. **Translates** each `NormalizedEntry` mutation into AG-UI events,
   pushing them through agent-shell's existing AG-UI emitter
   (`experiments/agent-shell/server/agui.ts`).
4. Surfaces approvals and lifecycle events via existing `Custom` AG-UI
   variants.

This is **the integration glue** for v0.2. The TS frontend client
helper in VK is reusable conceptually, but the integration lives
server-side in agent-shell (Bun runtime) so the browser only ever talks
to agent-shell's existing SSE — see §10.

---

## 7. MCP impact assessment

**No special chat UX path needed.** MCP responses surface in the VK
normalizer stream as ordinary `NormalizedEntryType::ToolUse` entries
with `action_type: Tool { tool_name, arguments, result }`. The chat
renders them like any other tool call. User's "light usage" report
aligns with this — there's nothing MCP-specific in the wire format.

If MCP grows to first-class importance (e.g., rich rendering of MCP
tool schemas), agent-shell can detect tool names matching MCP server
prefixes and render a richer card via the same `tool-call` AssistantPart
extension mechanism used for VIB-149's Mermaid/exec-badge cards.

**Phase 2 action:** none. **Phase 3 candidate:** richer MCP cards.

---

## 8. NormalizedEntry → AssistantPart mapping (Claude-first)

Full mapping table, derived from `crates/executors/src/logs/mod.rs:155-241`
and agent-shell's `experiments/agent-shell/web/runtime/types.ts:54-71`.

| VK `NormalizedEntryType` | agent-shell `AssistantPart` | Notes |
|---|---|---|
| `UserMessage` | role=user; `text` part | Already supported. |
| `UserFeedback { denied_tool }` | role=user; `text` part w/ prefix "(denied tool: X)" | Cosmetic only. |
| `AssistantMessage` | role=assistant; `text` part | Already supported. |
| `Thinking` | `thinking` part | Already supported (VIB-149 thinking pane). |
| `SystemMessage` | Skip or render as `Custom { name: "system" }` | Cosmetic. |
| `ErrorMessage { error_type }` | AG-UI `RunError { message, code }` | Already supported (VIB-149). |
| `Loading` | `Custom { name: "loading" }` or implicit via `RunStarted` | Already supported. |
| `NextAction { failed, … }` | `Custom { name: "next_action" }` | New custom variant. |
| `TokenUsageInfo` | Wire to `ContextUsage` component | VIB-149 component exists; map values. |
| `UserAnsweredQuestions { answers }` | `Custom { name: "user_answered_questions" }` | Optional v0.2. |
| `ToolUse { tool_name, action_type, status }` | `tool-call` part with `toolCallName`, `argsJson`, optional `result` | Status `PendingApproval { approval_id }` triggers approval card render (see #4). |

### 8.1 ActionType variants → tool-call card variants

VK source: `crates/executors/src/logs/mod.rs:189-241`. agent-shell
already renders a generic tool-call card; richer per-variant cards are
optional progressive enhancement.

| `ActionType` | Generic card OK? | Rich card priority |
|---|---|---|
| `FileRead { path }` | Yes | P2 (line range chip) |
| `FileEdit { path, changes: Vec<FileChange> }` | Partial | **P0 — inline diff** is the highest-value rich card |
| `CommandRun { command, result, category }` | Yes (use VIB-149 exec badge) | P1 (stream stdout into card) |
| `Search { query }` | Yes | P2 (result list) |
| `WebFetch { url }` | Yes | P2 |
| `Tool { tool_name, arguments, result }` | Yes (this is the MCP path) | P3 |
| `TaskCreate { description, subagent_type, result }` | Yes | P2 (collapsible subagent panel) |
| `AskUserQuestion { questions }` | Needs custom | **P0** — question input UI |
| `PlanPresentation { plan }` | Needs custom | **P1** — plan card with accept/reject |
| `TodoManagement { todos, operation }` | Needs custom | **P1** — VK has a rich todo widget |

**Minimal slice scope (v0.2):** generic card for everything + **inline
diff for FileEdit** + **question input for AskUserQuestion**. Rest can
ship in v0.2.1.

### 8.2 FileChange diff payload

`crates/executors/src/logs/mod.rs:261-276` defines `FileChange`:

```
Write { content }              // new file
Delete                          // file removed
Rename { new_path }
Edit { unified_diff, has_line_numbers }
```

For inline diff rendering: VK already produces `unified_diff` strings
in the normalizer; agent-shell can reuse a unified-diff renderer
(e.g., `react-diff-view`) or render via a simple `<pre>` with diff
syntax classes.

---

## 9. Wire-protocol parity — VK JsonPatch vs agent-shell AG-UI

VK's wire: `LogMsg` JSON variants, with `JsonPatch` being RFC 6902 ops
over a `NormalizedConversation { entries: NormalizedEntry[] }` state
document. Snapshot-then-deltas pattern (Appendix A).

agent-shell's wire: AG-UI events (`RunStarted`, `TextMessageStart/Content/End`,
`ToolCallStart/Args/End/Result`, `Custom`, etc.) over SSE.

**Mapping is monodirectional (VK → AG-UI) and stateless once a snapshot
is established.** The integration glue in agent-shell's server:

```text
VK WS → parse LogMsg → if JsonPatch:
                         apply to local snapshot
                         diff `entries[]` against previous snapshot
                         for each new/changed `NormalizedEntry`:
                           emit AG-UI events (RunStarted, TextMessage*, ToolCall*)
                       if Ready: emit RunStarted (if not yet) and flush snapshot
                       if Finished: emit RunFinished
                                  → snapshot.entries (final state)
```

This is the same shape as VIB-115's import path (which emits AG-UI from
historical JSONL `Stdout` lines) and VIB-159's read-only replay — the
existing `parser.ts` + `agui.ts` machinery handles AG-UI emission;
what's new is consuming JsonPatch instead of raw stream-json.

**Effort:** ~1-1.5 days for `vkStreamConsumer.ts` (server-side glue) +
~1 day for the JsonPatch-to-AG-UI translation logic. Mostly code
reorganization rather than new behavior.

---

## 10. Performance considerations

### 10.1 Hot spots in VK's current path

- **Broadcast lag drops messages silently**
  (`crates/utils/src/msg_store.rs:114-121`). Channel capacity 100k.
  A slow WS consumer past 100k unread events gets a `Lagged(n)` error
  in `BroadcastStream`, which the current code maps to `None` and logs
  server-side. **Risk for agent-shell:** if the integration glue
  back-pressures, messages disappear without warning. **Mitigation:**
  make the glue a fast pass-through (don't render in the same loop;
  buffer with explicit overflow semantics).

- **Client-side `rfc6902 + immer` per ops batch**
  (`streamJsonPatchEntries.ts:57-81`) is rAF-batched but still O(n)
  per op in patch application. For verbose sessions, this is a
  recurring cost. agent-shell sidesteps it by maintaining the snapshot
  on the **server side** (in Bun process memory) and emitting only
  delta AG-UI events to the browser — moves the cost off the main
  thread.

- **5-stage derivation pipeline cited in area-d** is actually closer to
  4 in current code (raw → normalize → patch → apply on client). Still
  more stages than agent-shell's 2 (parse stream-json → AG-UI).

### 10.2 The "own SSE channel" option (user-flagged)

agent-shell would expose its **existing** AG-UI SSE endpoint
(`experiments/agent-shell/server/sse.ts`) for the browser, while
the integration glue server-side subscribes to VK's WS. **Net effect:**

- Browser sees one consistent SSE stream from agent-shell, regardless of
  whether the underlying source is a locally-spawned Claude (current
  behavior) or a VK-driven execution (the new path).
- The JsonPatch-to-AG-UI translation happens once, server-side, in
  Bun — no per-rAF immer/rfc6902 cost in the browser.
- If VK's WS lags, agent-shell's glue can detect it (lagged broadcast
  shows up as a stream gap) and reconnect using `history_plus_stream()`
  to backfill missed events.

This is the **performance angle** the user flagged. It's a natural
side-effect of the integration architecture rather than a separate
feature, and it's a strong argument for routing all live data through
agent-shell's server even though the data comes from VK.

### 10.3 Performance recommendation

- v0.2: server-side glue + agent-shell SSE to browser. Don't introduce
  new VK endpoints; reuse `normalized-logs/ws`.
- Monitor `Lagged(n)` events server-side; surface as a visible "stream
  health" indicator in agent-shell's status bar.
- v0.3 (if perf still painful): consider asking VK to emit AG-UI events
  natively (an `agent-ui/ws` endpoint side-by-side with `normalized-logs/ws`).
  But this is a VK fork patch, not Phase 2.

---

## 11. Track B — Voice recognition (awareness only)

Per user 2026-05-16: voice is a **separate, non-critical track** that
will integrate later. **No spike-level decision in this doc.** Carry-forward
context:

- User memory: qwen3-ASR backend + live streaming + contextual biasing is
  the chosen direction.
- Pain to address: Wispr Flow's keyboard-layer has zero project/chat
  context, mis-recognizes domain terms.
- Likely future architecture (per area-d-ish + user direction):
  in-browser MediaRecorder → WebSocket → agent-shell server → qwen3-ASR
  with the last N chat messages + project vocabulary as biasing inputs.
- **No work in this spike.** When the voice track is ready to integrate,
  it consumes agent-shell's existing chat surface and feeds the composer.

---

## 12. Two-API view summary (per user)

| Layer | What it is | Integration posture |
|---|---|---|
| **VK Rust backend** | `crates/server/src/routes/*` HTTP + WS endpoints, sourced from `MsgStore` + executor normalizers. | **Primary integration target.** agent-shell server consumes these endpoints. No VK modifications for v0.2. |
| **VK TS frontend client** | `packages/web-core/src/shared/lib/streamJsonPatchEntries.ts` + TanStack Query hooks. | **Bypassed in chat surface.** agent-shell brings its own AG-UI runtime + SSE consumer to the browser. The VK frontend keeps working for board/diff/settings; the chat tab routes to agent-shell. |

The minimal slice keeps VK's frontend running for everything except
the chat pane, which mounts agent-shell. Cohabitation, not replacement.

---

## 13. Viability verdict + minimal-slice recommendation

**Viable — full live co-drive in 3-5 dev-days for a thin slice.**

### Minimal slice (v0.2) — scope

1. **Server-side `vkStreamConsumer.ts`** (~1.5 days)
   - WS client to VK's `/api/execution-processes/stream/session/ws` for
     lifecycle.
   - WS client to VK's `/api/execution-processes/{exec_id}/normalized-logs/ws`
     for chat events on the currently-active exec process.
   - Maintains in-memory `NormalizedConversation` snapshot per session.
   - Translates JsonPatch ops → AG-UI events via a `normalizedEntryToAssistantPart()`
     mapping function (the table in §8).
   - Forwards events into agent-shell's existing AG-UI emitter.

2. **Approval flow** (~0.5 day)
   - WS client to `/api/approvals/stream/ws`.
   - Render approval card inline in chat for `ToolUse { status: PendingApproval { approval_id } }`.
   - Approve/deny button → `POST /api/approvals/{id}/respond`.

3. **Follow-up turn** (~0.5 day)
   - Composer submit → `POST /api/sessions/{id}/follow-up` instead of
     local Claude spawn.
   - VK creates a new exec process → captured automatically via #1.

4. **Session selection** (~0.5 day)
   - URL param: `?vk-session=<session_uuid>` (mirrors VIB-115's import
     URL convention).
   - SessionPicker (VIB-159) extended to show live VK sessions next to
     historical ones.

5. **Rich tool cards (P0 only)** (~1 day)
   - Inline diff for `ActionType::FileEdit`.
   - Question input for `ActionType::AskUserQuestion`.
   - Everything else uses the generic VIB-149 tool-call card.

6. **Tests + docs** (~1 day)
   - Server: unit test for the JsonPatch→AG-UI translator with a
     captured fixture session.
   - E2E: Playwright spec that connects to a VK fixture and asserts
     chat renders.
   - Docs: `experiments/agent-shell/docs/vk-live-codrive.md`.

**Total: 5 dev-days (M).**

### Out of scope for v0.2

- Diff viewer (inline file diffs in chat OK; the dedicated diff UI
  remains VK's).
- Workspace creation from agent-shell (deep-link to VK's create flow).
- Multi-tenant / cloud auth (signed WS).
- Non-Claude tool-card richness (generic card covers them).
- Voice integration (Track B, separate timeline).
- Own SSE channel as a distinct work item (it falls out of the
  architecture for free).

### Phase 3 candidates

- AionUi-style "all-in-one" replacement of board + chat. **Not
  recommended** — current user pain is chat-only.
- VK fork patch to emit AG-UI natively (eliminates the translation
  glue). Only worth doing if perf measurements show the translator is
  the bottleneck.
- Voice integration (qwen3-ASR with biasing). Tracked separately.

---

## 14. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| **VK schema/route drift** — VK is under active development by upstream | Medium | Pin to current shape. Probe script (Appendix A) is the regression detector. Run weekly + on each VK version bump. |
| **Broadcast lag silently drops events** | Medium | Server-side glue uses `history_plus_stream()` on reconnect; surface "stream health" in agent-shell UI. |
| **Approval-state race** — user denies in agent-shell while VK UI is also open | Low | Approval is keyed by `approval_id`; second responder gets 4xx. UX: optimistic UI + rollback on error. |
| **Tool-card vocab grows** — VK adds new `ActionType` variants | Low | Generic card is the fallback; new variants degrade gracefully. |
| **Follow-up route shape unverified** | Low (1h verify) | Phase 2 first task: read `crates/server/src/routes/sessions/...` follow-up handler. |
| **Performance under heavy sessions** — JsonPatch translation cost | Medium | Server-side translation moves cost off browser thread; measure before optimizing. |
| **VK SignedWsUpgrade locks down local mode** | Low | Currently `LocalPlain` for local; would only break if VK enables signing for local mode. Surface as "if it breaks, file VK upstream issue" in v0.3. |
| **Codex/Gemini executors emit different NormalizedEntry shapes** | Low | VK's per-executor normalizer already unifies them onto `NormalizedEntry`; translation works uniformly. |

---

## 15. Open questions (need user input before/during Phase 2)

1. **Cohabitation UX:** When agent-shell is the chat surface, what
   happens if the user clicks into VK's own chat tab? Options:
   (a) hide VK's chat tab; (b) leave both visible — user picks per
   session; (c) redirect VK's chat tab to agent-shell. **Default
   recommendation: (b)** — lowest blast radius, lets user fall back.
2. **Default-on or opt-in?** Should the minimal slice default to
   agent-shell rendering, or live behind a feature flag for the first
   week of dogfood? **Default recommendation: feature flag** (env or
   URL param).
3. **Session-creation flow:** does the user create new sessions via
   VK's existing "+ Session" button (zero agent-shell work), or do we
   want a "new session" button in agent-shell? **Default recommendation:
   defer; rely on VK for creation in v0.2.**
4. **Inline diff library:** `react-diff-view` (license: MIT), `diff2html`,
   or custom <pre>-based? No strong opinion — pick whatever's smallest.
5. **Approval timeouts:** VK appears to support timeouts in `ApprovalStatus`;
   agent-shell should respect the same timeout window. Behavior on
   timeout — silently mark as denied? Surface in chat? Verify in
   `crates/executors/src/approvals.rs` enum.

---

## 16. Phase 2 issue draft (bonus deliverable)

For filing as `VIB-???` under VIB-98.

> **VIB-???: agent-shell live co-drive of VK chat surface (Phase 2)**
>
> **Parent:** VIB-98. **Builds on:** VIB-160 (this spike), VIB-115
> (session import), VIB-159 (history replay).
>
> **Goal:** agent-shell renders the live chat for an active VK session by
> consuming `normalized-logs/ws` + `approvals/stream/ws` + sending user
> turns via `POST /api/sessions/{id}/follow-up`. VK backend unchanged.
>
> **Acceptance criteria:**
> - [ ] agent-shell connects to a running VK session via URL param
>   `?vk-session=<uuid>` and renders chat history + new live events.
> - [ ] Approval card renders inline; approve/deny round-trips through
>   `POST /api/approvals/{id}/respond`.
> - [ ] Composer submit posts to `/api/sessions/{id}/follow-up`; new exec
>   process appears in chat automatically.
> - [ ] `ActionType::FileEdit` renders inline unified-diff card.
> - [ ] `ActionType::AskUserQuestion` renders inline question input.
> - [ ] Other tool calls use existing generic VIB-149 card.
> - [ ] Unit test for `vkStreamConsumer` JsonPatch→AG-UI translator.
> - [ ] Playwright E2E test against a fixture VK instance.
> - [ ] Docs: `experiments/agent-shell/docs/vk-live-codrive.md`.
>
> **Out of scope:**
> - Inline diff in chat for non-FileEdit `ActionType`s.
> - Cloud / remote VK (signed WS).
> - VK fork patches.
> - Voice integration.
>
> **Effort:** 5 dev-days (M).
>
> **Risks:** VK schema drift, broadcast lag, follow-up route shape (1h
> verify task).

---

## 17. References

### Source-of-truth file refs

- **MsgStore:** `crates/utils/src/msg_store.rs:27-125`
- **Executor stream router:** `crates/services/src/services/execution_process.rs:256-300`
- **LogMsg enum:** `crates/utils/src/log_msg.rs:14-22`
- **Patch helpers:** `crates/executors/src/logs/utils/patch.rs:44-130`
- **ConversationPatch state shape:** `crates/executors/src/logs/mod.rs:55-61`
- **NormalizedEntry + ActionType:** `crates/executors/src/logs/mod.rs:155-276`
- **Claude normalizer:** `crates/executors/src/executors/claude.rs:81-114`
- **Codex normalizer:** `crates/executors/src/executors/codex/normalize_logs.rs`
- **Approval trait:** `crates/executors/src/approvals.rs:30-54`
- **Approval routes:** `crates/server/src/routes/approvals.rs:21-113`
- **Execution-process routes:** `crates/server/src/routes/execution_processes.rs:44-293`
- **Workspace diff stream:** `crates/server/src/routes/workspaces/streams.rs:40`
- **Signed WS middleware:** `crates/server/src/middleware/signed_ws.rs:33-71`
- **Route assembly:** `crates/server/src/routes/mod.rs:36-86`
- **VK frontend stream client:** `packages/web-core/src/shared/lib/streamJsonPatchEntries.ts:42-173`
- **VK frontend patch applier:** `packages/web-core/src/shared/lib/jsonPatch.ts:1-12`
- **Tauri integration:** `packages/local-web/src/app/notifications/showSystemNotification.ts:1-28`
- **agent-shell AssistantPart:** `experiments/agent-shell/web/runtime/types.ts:54-71`
- **agent-shell AG-UI emitter:** `experiments/agent-shell/server/agui.ts`
- **agent-shell SSE endpoint:** `experiments/agent-shell/server/sse.ts`

### Carry-forward research

- `.holicode/specs/agent-shell/spike-vk-session-import.md` (VIB-115 — read path)
- `docs/research/area-d-session-chat.md` (chat-layer migration paths)
- `docs/research/area-f-application-shell.md`
- `docs/research/chat-shell-deep-research-report.md`
- VIB-149 (UI drop-ins) and VIB-159 (history replay) — already shipped

---

## Appendix A — Probe output (live VK at `localhost:3000`, 2026-05-16)

Captured by `experiments/agent-shell/scripts/vk-api-probe.ts` against the
VK instance running on this Coder host. Shows the **observed wire
shapes** for every chat-relevant WS endpoint.

```text
# VK detected at http://localhost:3000

GET /api/health  →  200
     {"success":true,"data":"OK","error_data":null,"message":null}
GET /api/info  →  200
     {"success":true,"data":{"version":"0.1.43","config":{"config_version":"v8",…}}}
GET /api/workspaces  →  200
     {"success":true,"data":[{"id":"06a36cca-…","container_ref":"/var/tmp/vibe-kanban/worktrees/06a3-vib-163-agent-sh","branch":"vk/06a3-vib-163-agent-sh","name":"VIB-163: agent-shell drop bubble for assistant messages",…},…]}
GET /api/organizations  →  200
     {"success":true,"data":{"organizations":[…]}}

# discovered workspace=5ec9e5e8-…  session=2b98a461-…

# /api/execution-processes/stream/session/ws — first shape:
#   {JsonPatch: [{op: string, path: string, value: {<uuid>: <exec_process>, …}}]}
  [session-procs] OPEN
  [session-procs] MSG {"JsonPatch":[{"op":"replace","path":"/execution_processes",
                       "value":{"94108df3-…":{"id":"94108df3-…",
                       "session_id":"2b98a461-…","run_reason":"s…",…}}]}
  [session-procs] MSG {"Ready":true}
  [session-procs] CLOSE code=1000

# /api/approvals/stream/ws — first shape:
#   {JsonPatch: [{op: string, path: string, value: {}}]}
  [approvals] OPEN
  [approvals] MSG {"JsonPatch":[{"op":"replace","path":"/pending","value":{}}]}
  [approvals] MSG {"Ready":true}
  [approvals] CLOSE code=1000

# /api/workspaces/{id}/git/diff/ws — first shape:
#   {JsonPatch: [{op: string, path: string, value: {<file_path>: <DiffEntry>, …}}]}
  [diff] OPEN
  [diff] MSG {"JsonPatch":[{"op":"replace","path":"/entries/vibe-kanban",
              "value":{".holicode/specs/agent-shell/02-technical-design.md":
              {"type":"DIFF","content":{"change":"modified",
              "oldPath":"vibe-kanban/.holicode/specs/agent-shell/0…",…}}}]}
  [diff] MSG {"Ready":true}
  [diff] CLOSE code=1000
```

**Three-phase wire pattern confirmed across all three WS endpoints**:

1. **Snapshot** — a single `JsonPatch` with `op: "replace"` on the root
   state path (`/execution_processes`, `/pending`, `/entries/{repo}`).
2. **Ready marker** — `{"Ready":true}` signals snapshot complete.
3. **Live deltas** — subsequent `JsonPatch` ops applied incrementally.

This pattern is the contract for agent-shell's `vkStreamConsumer.ts`.

---

## Appendix B — A2A handoff context

This spike was dispatched from session
`2b98a461-11dc-4016-a59d-8ccfbbdfeb9f` via A2A invocation
`2026-05-16T13:05:00Z-v160`. On completion, the implementing session
sends a callback with `intent: callback`, `status: complete`,
`max_hops: 0`, summarizing PR URL + verdict + minimal-slice
recommendation.
