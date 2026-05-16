# Spike: A2A Coordination + Mid-Turn Message Convergence

**Issue:** VIB-168 (research + design)
**Parent epic:** VIB-98
**Related:** VIB-48 (open, mid-turn input injection), VIB-151 (done, soft mid-turn interrupt), VIB-166 (holichat extraction), VIB-167 (holichat MCP spike), VIB-160 (chat-replacement viability)
**Status:** Design proposal — implementation drafts attached, NOT yet filed as issues
**Author:** vk session for VIB-168
**Date:** 2026-05-16

---

## 1. Problem statement

The holichat backend is the place where messages **converge** from multiple senders into a single LLM session. Today we have:

- **User → session**: `POST /messages` (idle) and `POST /pending` (mid-turn). VIB-151 buffers pending user messages in a FIFO queue and drains them at successful turn boundaries. **Solved for the user-only case.**
- **Peer agent → session**: VK MCP `run_session_prompt` exists, but it has no defined semantics when the target session is mid-turn. The A2A skill assumes the call lands cleanly; there is no contract for queueing, sender ack, or concurrent-peer arbitration.
- **Scheduler → session**: VK has wake-up timers but they reportedly fire without consulting session state — they fail in the "session is mid-turn" case.

The unsolved cross-cutting question: **what happens when two distinct senders (user + peer agent, two peers, scheduler + user, etc.) push messages into the same target session simultaneously?**

The good news: VIB-151 already provides the *structural shape* of the answer — a server-side FIFO buffer with explicit drain-at-boundary semantics, AG-UI lifecycle events (`MidTurnPending` / `MidTurnCanceled` / `MidTurnDelivered`), and a `drainInProgress` synchronous lock that prevents concurrent-turn race conditions. This design extends that foundation to cover all sender types and resolves the seven concrete scenarios in the issue.

---

## 2. Existing implementation (current state)

For reference, the live backend in `experiments/agent-shell/server/`:

```
PendingMessage { id, text, ts }
Session.pendingMessages: PendingMessage[]   // FIFO, single lane
Session.drainInProgress: boolean            // sync lock spanning boundary

POST /api/sessions/:id/messages    // idle-only; 409 if running
POST /api/sessions/:id/pending     // running-only; 409 if idle
DELETE /api/sessions/:id/pending/:pendingId   // cancel before drain
POST /api/sessions/:id/cancel      // hard-cancel current turn

AG-UI events:
  MidTurnPending  { pendingId, text, ts }
  MidTurnCanceled { pendingId }
  MidTurnDelivered{ pendingIds, text, runId }

runTurnLoop drains at successful turn boundary, coalesces queue into:
  "[USER MID-TURN] <ISO8601> <text>"  joined by \n\n
```

**Drain semantics today:** drain only on `lastTurnOutcome === 'success'`; preserve queue on `failed` / `cancelled` so the user retains control. Buffer is unbounded. Sender identity is implicit (one sender — the user — per channel).

---

## 3. Prior-art survey

### 3.1 Comparison table

| System | Mid-turn input | Buffer placement | Queue semantics | Sender ID | Sender ack | Source |
|---|---|---|---|---|---|---|
| **ChatGPT (consumer)** | Reject / cancel-and-replace for fast models; **"Update" sidebar** for thinking models injects context into current turn | Client-side; no documented server queue | None for fast models; amend-in-flight for slow ones | Implicit (user only) | Stop button | [TechRadar](https://www.techradar.com/ai-platforms-assistants/chatgpt/you-can-now-interrupt-chatgpt-as-it-learns-to-take-feedback-on-the-fly), [OpenAI Community](https://community.openai.com/t/feature-request-message-queue-while-gpt-is-generating-responses/1155949) |
| **Manus** | Mid-task injection treated as human-in-loop steer; agent polls between tool calls | Server-side task state | Implicit (one user, one task) | Implicit | Webhook events (`Task Progress`, `stop_reason: "ask"`) | [Manus webhooks](https://open.manus.im/docs/webhooks) |
| **Cursor** | **Three-way action**: Send / Queue / Stop & Send — user picks at submit time | Server-side FIFO queue | FIFO multi-message, drained after current loop | Implicit | Composer shows queued count | [Cursor forum](https://forum.cursor.com/t/queue-chat-messages-during-active-cursor-agent-runs/102089) |
| **GitHub Copilot Chat** | Cancel-and-replace (no queue) | n/a | n/a — explicit request open ([#262950](https://github.com/microsoft/vscode/issues/262950)) | Implicit | Stop button | GitHub issue |
| **Claude.ai / Claude Code** | Streaming-input mode in SDK supports inject+interrupt; CLI subagents = kill-or-background only | Client (SDK queue) | App-managed | Implicit | None | [Anthropic SDK docs](https://platform.claude.com/docs/en/agent-sdk/streaming-vs-single-mode), [claude-code#21419](https://github.com/anthropics/claude-code/issues/21419) |
| **OpenHands** | **First-class** — `Conversation.send_message()` appends to shared event log; agent picks up at next step boundary | Server-side event log (FIFO) | FIFO, no coalescing | **Explicit** `EventSource` enum: `USER` / `AGENT` / `ENVIRONMENT` / `BACKEND` | Implicit (event appears in stream) | [OpenHands docs](https://docs.openhands.dev/sdk/guides/convo-send-message-while-running) |
| **Goose** | UI accepts queued messages; backend frequently fails to drain (open bug) | Client-side display queue, no reliable server consumer | — | None | UI badge only | [block/goose#6579](https://github.com/block/goose/issues/6579) |
| **Aider** | Single-shot per request; Ctrl-C cancels, no queue | None | — | n/a | n/a | [Aider tips](https://aider.chat/docs/usage/tips.html) |
| **Continue.dev** | Stop button (historically UI-only hide) | None | — | n/a | n/a | [continue#573](https://github.com/continuedev/continue/issues/573) |
| **LangGraph** | `interrupt()` is **pull-from-inside-node**; no external push into running node. Resume via `Command(resume=...)` keyed by `interrupt_id` | Per-`thread_id` checkpointer | ID-keyed resume map, not time-ordered | None (payload opaque) | None | [LangGraph interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts) |
| **CrewAI** | None natively — handoffs at task boundaries only; docs recommend external broker (RabbitMQ) for mid-task messaging | None | n/a | Implicit (calling agent) | None | [CrewAI Flows](https://docs.crewai.com/en/concepts/flows) |
| **opencode FR (proposed)** | `POST /session/{id}/message { delivery: "inject"\|"queue"\|"interrupt" }` — explicit triad | Server | App-defined per delivery mode | Not discussed | Not discussed | [opencode#21388](https://github.com/anomalyco/opencode/issues/21388) |
| **CopilotKit AG-UI spec** | `RUN_FINISHED.outcome = "interrupt"` + `interrupt: { id, reason, payload }`; symmetric `resume` on next `RunAgentInput` | Single open interrupt per run | No queue at protocol level | `role` enum: `developer\|system\|assistant\|user\|tool` on `TEXT_MESSAGE_START`; `RAW.source` | Per-event lifecycle but no per-message ack | [AG-UI Interrupts draft](https://docs.ag-ui.com/drafts/interrupts) |
| **assistant-ui** | Cancel via `cancelRun()`; AG-UI runtime exposes `getPendingInterrupts()` / `submitInterruptResponses()` | None for follow-up queue | — | Message `role` only | None | [assistant-ui AG-UI runtime](https://www.assistant-ui.com/docs/runtimes/ag-ui/runtime-options) |
| **Vercel AI SDK** | `stop()` to abort; no queue | None | — | Message `role` only | Status states (`submitted\|streaming\|ready\|error`) | [Vercel AI: stopping streams](https://ai-sdk.dev/docs/advanced/stopping-streams) |
| **MCP (Model Context Protocol)** | `notifications/cancelled { requestId, reason? }` — fire-and-forget, race-condition-safe | n/a (per-request) | None | Implicit per connection direction | None at protocol layer | [MCP cancellation](https://modelcontextprotocol.io/specification/2025-03-26/basic/utilities/cancellation) |
| **OpenAI Realtime API** | Voice barge-in: server VAD emits `conversation.interrupted`; client truncates with `audio_end_ms` | Audio buffer = implicit queue | Truncate-and-reconcile by playback cursor | `role` on conversation items | Lifecycle events | [Realtime conversations](https://platform.openai.com/docs/guides/realtime-conversations) |
| **Temporal signals** | At-least-once async messages appended to durable workflow history; deterministic replay; workflow `await`s by signal name | Workflow history (durable) | Per-signal-channel FIFO; cross-channel unordered | Signal name + metadata | At-least-once delivery contract | [Temporal message passing](https://docs.temporal.io/encyclopedia/workflow-message-passing#signals) |
| **Erlang process mailbox** | Selective receive — pattern-match on arrival order, skip non-matching | Per-process unbounded FIFO | Per-sender FIFO; cross-sender unordered | `self()` convention | None (built atop with correlation IDs) | Armstrong, *Programming Erlang* ch.8 |
| **Akka actors** | Pluggable mailbox: `UnboundedMailbox`, `BoundedMailbox`, `UnboundedPriorityMailbox`, **`ControlAwareMailbox`** (two-lane); `stash()` for state-aware deferral | Per-actor | Choose at config: FIFO / priority / bounded / two-lane control | `sender()` reference | `ask` pattern (correlation ID) | [Akka mailboxes](https://doc.akka.io/libraries/akka-core/current/typed/mailboxes.html) |

**Survey count: 19 systems.** Acceptance criterion (≥ 6) cleared with margin.

### 3.2 Cross-cutting observations

1. **Server-side FIFO append at step-boundary delivery is the convergent pattern** for any system that takes mid-turn input seriously (OpenHands, Cursor, opencode FR). True mid-stream preemption is universally avoided as unsafe.
2. **Sender identity is rare** — only OpenHands has an explicit `EventSource` enum that separates *attribution* from *LLM role*. This is the single most-borrow-worthy pattern: it gives us a clean way to tag who pushed a message without conflating with the prompt-shape role.
3. **Sender-side ack is universally absent** — the implicit ack is "your message appears in the stream / event log." This is fine for fire-and-forget but breaks down for peer agents that need a structured reply (queued / delivered / rejected / failed).
4. **No system surfaces a clean "queued" badge except Cursor.** This is a UX opportunity, not a hard problem.
5. **The opencode FR triad (`inject` / `queue` / `interrupt`) + OpenHands' `EventSource` enum = a strong north-star pair** — covers delivery-mode and attribution, the two axes everyone else handles partially.
6. **AG-UI is the closest thing to a spec we should align with on the wire.** Its 17 event types, `role` enum, `RUN_FINISHED.outcome = "interrupt"` + `resume` channel, and `RAW` / `CUSTOM` escape hatches give us a venue (the AG-UI drafts discussion #827) for proposing a `QUEUED_MESSAGE` event upstream rather than forking.
7. **Actor-model patterns directly applicable**: per-sender FIFO sub-queues (Temporal-style), control lane for cancel/override (Akka `ControlAwareMailbox`), stash-on-state (defer when not in receive-able state), correlation IDs for ack semantics.

---

## 4. Design proposal

### 4.1 Naming

This is the **converged message-injection layer**. Internally: the *session mailbox*. The existing `pendingMessages` field becomes `mailbox` and the type extends from a flat list to a sender-tagged envelope.

### 4.2 Envelope schema (chosen)

```typescript
type SenderKind = 'user' | 'agent' | 'scheduler' | 'system';

interface InboundMessage {
  // Server-assigned, returned to sender for cancellation + ack correlation
  id: string;                       // 'pending-<uuid>'
  // Authoring sender. Separates ATTRIBUTION from LLM ROLE (per OpenHands EventSource).
  source: SenderKind;
  // Free-text payload to inject into the next prompt
  text: string;
  // Server-assigned enqueue time (ms epoch)
  ts: number;
  // Present iff source === 'agent'. From the A2A front matter when the
  // peer arrives via run_session_prompt; lets the LLM differentiate
  // "you have a message from agent X about invocation Y"
  fromSessionId?: string;
  invocationId?: string;            // a2a_version + invocation_id
  // Present iff source === 'scheduler'. Identifies the wake-up rule.
  schedulerRuleId?: string;
  // Optional sender hints
  priority?: 'normal' | 'high';     // see §4.5 — only certain sources may set 'high'
  expiresAt?: number;               // sender-requested TTL; server caps
}
```

**Tradeoff**: A richer envelope per message vs. a single text blob. Cost: schema migration on the existing `PendingMessage` shape; serialization in the session log adds bytes. Benefit: every downstream decision (rendering, prompt-prefix selection, ack routing, fairness scheduling, observability) can read `source` directly instead of inferring.

### 4.3 Buffer placement: server-side (chosen)

The session mailbox lives in the holichat backend session record. **Tradeoff**: server-side complicates client cancel-before-send semantics (the client now races the network) but it is the only choice that handles peer-agent injection — there is no client in the room when a peer agent pushes a message via the MCP RPC. Client-side queueing is *additive* if needed for UX, not a substitute.

### 4.4 Lanes (chosen): single mailbox, per-source FIFO, round-robin drain with user-lane weighting

We extend the current single FIFO into **logical lanes by `source`**: `user`, `agent`, `scheduler`. The mailbox is still one ordered list (Erlang-style per-sender FIFO), but the drain step picks messages with a **weighted round-robin** discipline:

- **Default weights:** `user: 2, agent: 1, scheduler: 1`. The user lane drains twice per cycle so a chatty peer cannot starve a typing user.
- **Coalescing within a drain cycle:** all messages selected in one drain cycle are joined into a single prompt with source-tagged prefixes (see §4.6). This preserves the current "one new turn per drain" behavior — we don't fan out into N micro-turns.
- **Ordering guarantee:** per-source FIFO. Cross-source ordering is not promised — the only durable guarantee is that messages from the same sender arrive in send order.

**Alternative considered:** per-source separate mailboxes drained sequentially. Rejected because it loses the ability to coalesce a related user-and-peer pair into one turn.

**Alternative considered:** Akka `ControlAwareMailbox`-style fast lane. Adopted partially — we reserve `priority: 'high'` for `source === 'user'` cancel/override messages (see §4.10), which are processed at the *next checkpoint*, not deferred to the next boundary.

### 4.5 Backpressure & quotas (chosen)

- **User lane: unbounded.** Throttling the human is unacceptable.
- **Agent lane: per-sender quota** of 3 unacked messages from any one `fromSessionId`. Over-quota = synchronous `429 Too Many Pending` reply to the sender (peer agent gets back `{ status: 'rejected', reason: 'sender_quota_exceeded', retryAfterMs: <hint> }`).
- **Scheduler lane: bounded coalesce.** If a scheduled wake-up arrives and the lane already contains one from the same `schedulerRuleId`, replace (latest-wins for the same rule). Different rules stack normally.
- **Total mailbox cap: 50 entries.** Beyond that, new messages are rejected with `{ status: 'rejected', reason: 'mailbox_full' }`. **Tradeoff**: drops sender's message rather than dropping an existing entry — the rejection is explicit and the sender can retry. Silent oldest-drop would lose user input.

### 4.6 Prompt assembly at drain (chosen)

Today: `[USER MID-TURN] <ISO> <text>` for each pending entry, joined with `\n\n`. We extend to source-tagged prefixes:

```
[USER MID-TURN] 2026-05-16T13:42:18Z <text>
[AGENT MID-TURN from=<sessionId>:<invocationId>] 2026-05-16T13:42:19Z <text>
[SCHEDULER WAKE rule=<ruleId>] 2026-05-16T13:43:00Z <text>
```

Within a drain cycle the order is: `user` first, then `agent` (sorted by `fromSessionId, ts`), then `scheduler`. The agent thus reads its inbox top-down with the human's voice first.

**Tradeoff**: Source-tagged prefixes baked into the prompt — alternatives include separate user/system turns (one mailbox entry = one synthetic message). Rejected because (a) Claude / GPT system-message semantics for inbound peer messages are ambiguous, (b) one turn per drain keeps the runId/`MidTurnDelivered` correlation clean.

### 4.7 Delivery boundary (chosen): turn-boundary only, NO mid-stream preemption

Drain happens at the existing successful-turn boundary in `runTurnLoop`. No mid-stream preemption between tool calls (yet) — see §4.10 for the control-lane exception and §6 for the future-work hook. **Tradeoff**: a peer message can wait up to one full LLM turn before delivery. In practice this is bounded (seconds to minutes) and predictable.

### 4.8 Sender ack protocol (chosen)

Every enqueue returns a structured ack synchronously:

```typescript
type EnqueueAck =
  | { status: 'queued',    pendingId: string, ts: number, position: number }
  | { status: 'rejected',  reason: 'mailbox_full' | 'sender_quota_exceeded' | 'session_not_found' | 'session_terminal', retryAfterMs?: number }
  | { status: 'delivered', runId: string, ts: number }  // only when delivery happens synchronously (rare; idle session)
```

Followed asynchronously (when applicable) by:

- **`MidTurnDelivered` AG-UI event** (already exists) — broadcast on the SSE channel.
- **Sender-targeted callback** (NEW for peer agents): when an `agent` source message is drained, the backend sends an A2A callback to `fromSessionId` carrying `{ status: 'delivered', deliveredAt, runId, in_response_to: invocationId }`. This closes the loop the A2A skill currently leaves open.

**Tradeoff**: Sender callbacks require the backend to be able to call peer sessions back — couples holichat to whatever orchestrator surface exposes "post message to session X." Today that is the VK MCP `run_session_prompt`; in holichat post-extraction it could be a direct RPC. We hide this behind a `peerCallback` injectable so the implementation is swappable.

### 4.9 Scheduler integration (chosen): scheduler is just another sender

A scheduled wake-up is an `InboundMessage` with `source: 'scheduler'`. The scheduler subsystem becomes a thin client of the mailbox API; it does not have its own session-state-aware code path. **Tradeoff**: schedules that *must* preempt mid-turn (e.g., "stop at 5pm sharp") aren't supported by this design — they'd need to escalate to a cancel. We deem that out of scope (VIB-168 issue body): scheduled wake-ups are notifications, not deadlines.

This solves the VK-broken-wakeup problem because the wake-up never tries to inspect "is the session busy?" — it just posts to the mailbox, and the mailbox handles the rest. The `mailbox_full` rejection covers the only failure mode.

### 4.10 Cancel + override semantics (chosen)

- **User mid-turn cancel** (`POST /cancel`) — unchanged. Hard-cancels the current turn; the mailbox is preserved across cancellation (per existing VIB-151 logic), so the user can decide what to do with queued peer/scheduler messages before issuing a fresh `POST /messages`.
- **User mid-turn override** (`POST /pending` with `priority: 'high'` — NEW) — cancels the current turn at the next tool-call checkpoint (NOT mid-token; uses the existing `s.cancelled = true` flag + emitter cancel) and *starts a new turn that includes the high-priority user message at the top of the drained mailbox*. This is the holichat answer to ChatGPT's "Update" sidebar. **Tradeoff**: introduces one new control-flow path through `runTurn`; testing burden non-trivial. Rejected alternative: synchronous mid-stream preemption (true Akka-style control lane) — we'd need fine-grained safe-points the LLM provider doesn't expose.
- **Peer cancel of own queued message** — peer agent can `DELETE /pending/:id` on its own messages (server validates `fromSessionId` match). Other peers' messages are not deletable.
- **User can cancel any queued message** via the existing UI delete — including peer/scheduler entries.

### 4.11 Mid-turn UI visibility (chosen)

The composer banner that today shows the user's own pending messages extends to show all mailbox entries with source attribution:

```
[Mailbox: 3 pending]
  user      2s ago    "wait, use Postgres not MySQL"        [cancel]
  agent     1s ago    "VIB-160 spike: I need your decision" [cancel]
  scheduler 30s ago   "wake-up: check CI"                   [cancel]
```

User can cancel any entry. The `MidTurnPending` event extends to carry `source` so the UI can render the lane icon. **Tradeoff**: privacy / clutter — if peers spam, the UI gets noisy. The mailbox cap + per-sender quota are the relief valve.

### 4.12 Wire protocol additions

```
POST /api/sessions/:id/pending
Body: { text, source?, fromSessionId?, invocationId?, schedulerRuleId?, priority? }
  source defaults to 'user'; 'agent' and 'scheduler' require correlated fields and a future auth check
Response: EnqueueAck (see §4.8)

DELETE /api/sessions/:id/pending/:pendingId
  Validates: caller may delete iff source === 'user' OR fromSessionId matches caller's session

GET /api/sessions/:id/mailbox  (NEW)
  Returns current mailbox contents for UI render; SSE MidTurnPending events are the primary feed,
  this is the cold-start fetch on page load.
```

AG-UI event extensions:

```typescript
interface MidTurnPending {
  type: 'MidTurnPending';
  pendingId: string;
  text: string;
  ts: number;
  source: SenderKind;             // NEW
  fromSessionId?: string;         // NEW
  schedulerRuleId?: string;       // NEW
}

interface MidTurnDelivered {
  type: 'MidTurnDelivered';
  pendingIds: string[];
  text: string;
  runId: string;
  deliveredSources: SenderKind[]; // NEW (de-duped list of source kinds drained)
}
```

We propose `QUEUED_MESSAGE` upstream to AG-UI as a `CUSTOM` event first (per the assistant-ui/AG-UI synthesis), keeping us spec-compatible while the upstream catches up.

---

## 5. Sequence diagrams for the seven scenarios

The diagrams use the names: **User**, **PeerB** / **PeerC** (peer agents via A2A), **Scheduler**, **Server** (holichat backend), **LLM** (the executor process).

### Scenario 1: Sequential separate turns (currently works)

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant Server
    participant LLM
    User->>Server: POST /messages "do X"
    Server->>LLM: runTurn(text=X, runId=T1)
    LLM-->>Server: streamed events
    Server-->>User: SSE: RunStarted ... RunFinished{T1}
    Note over Server: status=ready, mailbox empty
    PeerB->>Server: run_session_prompt (becomes POST /pending source=agent)
    Note over Server: status=ready → enqueue & immediately drain (no in-flight turn)
    Server->>LLM: runTurn(text="[AGENT MID-TURN ...] ...", runId=T2)
    LLM-->>Server: streamed events
    Server-->>PeerB: A2A callback {status:delivered, runId=T2}
```

Behavior: when idle, an `agent` source message is delivered immediately (synchronous drain) — no need to wait for the next-boundary tick.

### Scenario 2: User mid-turn input (extends VIB-151)

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant Server
    participant LLM
    User->>Server: POST /messages "X"
    Server->>LLM: runTurn(X, T1)
    User->>Server: POST /pending {text:"Y", source:user}
    Server-->>User: 202 {pendingId:P1, status:queued, position:1}
    Server-->>User: SSE: MidTurnPending{P1, source:user}
    LLM-->>Server: ... RunFinished{T1}
    Note over Server: drainInProgress=true; drain mailbox
    Server-->>User: SSE: MidTurnDelivered{[P1], runId:T2}
    Server->>LLM: runTurn("[USER MID-TURN] ... Y", T2)
```

Behavior: identical to today, plus the structured `EnqueueAck` body and per-source AG-UI tags.

### Scenario 3: Peer-agent mid-turn input (UNSOLVED → SOLVED)

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant PeerB
    participant Server
    participant LLM
    User->>Server: POST /messages "X"
    Server->>LLM: runTurn(X, T1)
    PeerB->>Server: POST /pending {text:"Q", source:agent, fromSessionId:B, invocationId:Iv1}
    Server-->>PeerB: 202 {pendingId:P1, status:queued, position:1}
    Server-->>User: SSE: MidTurnPending{P1, source:agent, fromSessionId:B}
    LLM-->>Server: ... RunFinished{T1}
    Server-->>User: SSE: MidTurnDelivered{[P1], runId:T2, sources:[agent]}
    Server->>LLM: runTurn("[AGENT MID-TURN from=B:Iv1] Q", T2)
    LLM-->>Server: ... RunFinished{T2} containing reply
    Server-->>PeerB: A2A callback {status:complete, in_response_to:Iv1, body:<reply extract>}
```

Behavior: peer agent gets two structured signals — a synchronous `queued` ack on enqueue, then an async A2A callback on delivery. Currently the A2A skill only supports the second; this design adds the first.

### Scenario 4: Concurrent peer messages (UNSOLVED → SOLVED)

```mermaid
sequenceDiagram
    autonumber
    participant PeerB
    participant PeerC
    participant Server
    participant LLM
    Note over Server: turn T1 in flight
    PeerB->>Server: POST /pending {source:agent, fromSessionId:B, "Q1"}
    PeerC->>Server: POST /pending {source:agent, fromSessionId:C, "Q2"}
    Server-->>PeerB: 202 {pendingId:P1, position:1}
    Server-->>PeerC: 202 {pendingId:P2, position:2}
    Note over Server: turn T1 finishes
    Note over Server: drain: per-source FIFO; B-msgs first then C-msgs (cross-source order = enqueue order)
    Server->>LLM: runTurn("[AGENT MID-TURN from=B:Iv1] Q1\n\n[AGENT MID-TURN from=C:Iv2] Q2", T2)
    LLM-->>Server: ... RunFinished{T2}
    Server-->>PeerB: A2A callback {status:complete, runId:T2}
    Server-->>PeerC: A2A callback {status:complete, runId:T2}
```

Behavior: both peers' messages are merged into one new turn; the LLM's system prompt sees them as labeled mid-turn injections from distinct senders. Both senders receive callbacks tied to the same `runId` so they can correlate.

**Tradeoff** considered: split into two separate turns (T2 then T3). Rejected because (a) doubles the LLM cost for a near-trivial case, (b) makes it harder for the agent to see related peer messages together.

### Scenario 5: Scheduled wake-up while busy (UNSOLVED → SOLVED)

```mermaid
sequenceDiagram
    autonumber
    participant Scheduler
    participant Server
    participant LLM
    Note over Server: turn T1 in flight
    Scheduler->>Server: POST /pending {source:scheduler, schedulerRuleId:R1, "wake: check CI"}
    alt mailbox under cap, no duplicate from R1
        Server-->>Scheduler: 202 {pendingId:P1, status:queued}
    else duplicate from R1 already queued
        Server-->>Scheduler: 202 {pendingId:P1', status:queued, replaced:P_prev}
    end
    LLM-->>Server: ... RunFinished{T1}
    Server->>LLM: runTurn("[SCHEDULER WAKE rule=R1] wake: check CI", T2)
```

Behavior: scheduler never asks "are you busy?" — it just enqueues. Mailbox handles deduplication per `schedulerRuleId` (latest-wins for the same rule).

### Scenario 6: User cancels mid-turn while a peer message is buffered

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant PeerB
    participant Server
    participant LLM
    Note over Server: turn T1 in flight, mailbox=[{P1, source:agent, from:B}]
    User->>Server: POST /cancel
    Server->>LLM: emitter.cancel(), activeProc.cancel()
    Note over Server: lastTurnOutcome=cancelled → mailbox PRESERVED
    Server-->>User: SSE: RunFinished{T1, status:cancelled}
    Note over Server: status=ready, mailbox=[{P1}]
    alt User decides to discard peer message
        User->>Server: DELETE /pending/P1
        Server-->>PeerB: A2A callback {status:rejected, reason:cancelled_by_user, in_response_to:Iv1}
    else User accepts peer message
        User->>Server: POST /messages "noted, but first answer agent B"
        Note over Server: starts T2; runs to success → drains mailbox into T3
    end
```

Behavior: user wins. Cancellation does NOT auto-flush the mailbox (preserves current VIB-151 semantics). User explicitly decides what to do with queued peer/scheduler messages; cancellation of a peer entry triggers a `rejected` A2A callback so the sender knows.

### Scenario 7: Long buffered queue + user wants to clear

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant Server
    Note over Server: mailbox=[P1:user, P2:agent, P3:scheduler]
    User->>Server: GET /mailbox
    Server-->>User: [{P1,user,...}, {P2,agent,from:B,...}, {P3,scheduler,rule:R1,...}]
    User->>Server: DELETE /pending/P2
    Server-->>Server: A2A callback to B {status:rejected, reason:cancelled_by_user}
    Server-->>User: SSE: MidTurnCanceled{P2}
    User->>Server: DELETE /pending/P3
    Server-->>User: SSE: MidTurnCanceled{P3}
    Note over Server: mailbox=[P1]
```

Behavior: user has full control over the queue. UI lists all entries with source attribution; per-entry cancel works for any source. Cancelling a peer entry triggers a sender-targeted A2A `rejected` callback; cancelling a scheduler entry is silent (the scheduler doesn't need to know).

---

## 6. Open questions for user review

1. **High-priority user override** (§4.10) — do we want a "stop current turn at next tool-call checkpoint AND inject" affordance now, or split into a follow-up issue? Today's `POST /cancel` + user-issues-new-`POST /messages` is two steps; the proposed one-step `priority: 'high'` collapses them but adds a control-flow path. **Recommendation:** ship in the same wave as the envelope schema — the cost is one branch in `runTurnLoop`.

2. **Sender-targeted A2A callback transport** (§4.8) — do we hardcode `mcp__vibe_kanban__run_session_prompt` for now or design a pluggable `peerCallback` interface so a holichat-MCP variant can swap in later? **Recommendation:** pluggable interface, default-bound to the VK MCP today. Aligns with VIB-167 (holichat MCP spike) and VIB-166 (extraction).

3. **Mailbox cap = 50, per-sender quota = 3** (§4.5) — these are guesses. Worth a follow-up to make them configurable per session and to add metrics so we can tune from real data.

4. **Mid-stream preemption (future)** — explicitly NOT in scope for v1. If we want it later, the natural safe-point is between Claude tool calls (the existing parser already surfaces these). Filing as a stub follow-up to make sure the option stays open.

5. **AG-UI upstream proposal** — do we want to file a `CUSTOM` event `QUEUED_MESSAGE` against AG-UI discussion #827 in parallel with implementation, or wait until our v1 ships? **Recommendation:** file a concept comment now (cheap), full proposal after we have running code.

---

## 7. Follow-up implementation issue drafts

Drafts ONLY — file after user approval. Each is sized as a single-day or two-day task; the four together implement the v1 design above.

### Draft 1 — [holichat] Mailbox envelope schema + per-source FIFO drain

**Scope:** Rename `pendingMessages` → `mailbox`, extend `PendingMessage` to `InboundMessage` with `{ source, fromSessionId?, invocationId?, schedulerRuleId?, priority? }`. Update `POST /pending` to accept the extended body (`source` defaults to `'user'`; reject `agent`/`scheduler` until ack handling lands). Update `runTurnLoop` drain to per-source FIFO + weighted round-robin (`user:2, agent:1, scheduler:1`). Extend the `[... MID-TURN]` prompt prefix to vary by source. Extend `MidTurnPending` / `MidTurnDelivered` AG-UI events with the new fields. Add a `GET /mailbox` route for UI cold-start.

**Acceptance criteria sketch:**
- New envelope shape serialized through session log + AG-UI events
- Existing user-only happy path remains green (VIB-151 tests)
- Per-source FIFO + weighted drain proven by unit tests against a synthesized mailbox
- `GET /mailbox` returns correct contents matching emitted `MidTurnPending` events
- Documentation updated in `experiments/agent-shell/docs/`

### Draft 2 — [holichat] Peer-agent sender ack protocol

**Scope:** Implement the `EnqueueAck` response shape (`queued | rejected | delivered`) on `POST /pending`. Add per-sender quota (3 unacked per `fromSessionId`) and total mailbox cap (50) with structured rejection reasons. Implement the asynchronous sender-targeted callback: on drain of an `agent` source message, dispatch an A2A callback to `fromSessionId` carrying `{ status, in_response_to, runId, body? }`. Make the callback transport pluggable (`PeerCallback` interface) with VK MCP as the default implementation. Add `DELETE /pending/:id` ownership validation (peer may delete its own messages only).

**Acceptance criteria sketch:**
- Synchronous ack returned in 100% of cases
- Quota / cap rejection paths tested with hand-crafted requests
- A2A callback fires after `MidTurnDelivered` with correct `in_response_to`
- Pluggable callback interface — unit test swaps in a mock callback
- Peer cannot delete another peer's queued message

### Draft 3 — [holichat] Scheduler-as-sender integration

**Scope:** Refactor the existing wake-up mechanism (or build the minimal one) to call `POST /pending` with `source: 'scheduler'` instead of trying to bypass session state. Implement `schedulerRuleId`-based coalescing (latest-wins per rule). Document the migration path for any existing wake-up call sites. Add metrics emitting for scheduler enqueue / reject / replace events.

**Acceptance criteria sketch:**
- Wake-up while idle → immediate drain → new turn
- Wake-up while busy → enqueued, drained at next successful boundary
- Two wake-ups from same `schedulerRuleId` → second replaces first
- Two wake-ups from different rules → both queued, both drained

### Draft 4 — [holichat] Mailbox UI with source attribution + per-entry cancel

**Scope:** Extend the composer banner to render mailbox entries with source icons (`user` / `agent` / `scheduler`), per-entry timestamp, and cancel control. Implement the `GET /mailbox` initial-fetch on page load. Surface per-source totals (e.g., `2 peer, 1 user, 0 scheduler`). Render the `MidTurnPending`/`MidTurnCanceled`/`MidTurnDelivered` events with source-aware styling.

**Acceptance criteria sketch:**
- Banner renders correctly for mixed-source mailbox states
- Per-entry cancel works for any source (subject to ownership rules)
- Initial page load fetches `GET /mailbox` and renders without waiting for SSE
- Playwright spec exercises a 3-source mailbox

---

## 8. References

- Issue VIB-168 (this design)
- VIB-151 — soft mid-turn interrupt (`experiments/agent-shell/server/routes.ts`, `sessions.ts`)
- A2A skill — `.claude/skills/agent-session-protocol/SKILL.md`
- AG-UI events — `experiments/agent-shell/shared/agui-types.ts`
- See §3 for external prior-art links (19 systems surveyed).

---

## 9. Appendix: design decisions index

| Decision | Choice | Section | Tradeoff |
|---|---|---|---|
| Envelope shape | Sender-tagged `InboundMessage` | §4.2 | Larger log, but per-source decisions become trivial |
| Buffer placement | Server-side | §4.3 | Required for peer injection |
| Lane model | Per-source FIFO, weighted round-robin drain | §4.4 | Cross-source ordering not guaranteed |
| Backpressure | User unbounded, agent quota 3, scheduler coalesce, total cap 50 | §4.5 | Explicit rejection vs silent drop |
| Prompt assembly | Tagged prefix per source, one turn per drain | §4.6 | LLM sees pseudo-quoted messages, not real roles |
| Delivery boundary | Turn-end only (v1) | §4.7 | Up to one turn of latency for peer messages |
| Sender ack | Sync `EnqueueAck` + async A2A callback for `agent` | §4.8 | Coupling to A2A transport (mitigated by pluggable interface) |
| Scheduler model | Scheduler is just another sender | §4.9 | No mid-turn "hard deadline" support |
| User override | Optional `priority:'high'` cancels at next checkpoint | §4.10 | New control-flow path in runTurnLoop |
| UI visibility | All entries shown with source + cancel | §4.11 | UI noise relief via quota / cap |
