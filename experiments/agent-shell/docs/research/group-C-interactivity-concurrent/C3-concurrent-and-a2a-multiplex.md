# C3 — Concurrent interaction + A2A multiplex

> Group C HIGH-priority deliverable for VIB-146 (parent VIB-143). Companion to C1 (basic widgets) and C2 (advanced widgets). **Mermaid sequence diagrams are mandatory** (see §3 and §6). Cross-links **VIB-48** (mid-turn user input injection — implementation issue informed by this research).

## Scope

Two related concurrency problems for the agent-shell:

1. **Concurrent input incorporation** — user types while the agent is running; how does the agent see and integrate that input *before* the current turn completes? Distinct from queueing (covered in VIB-142 by `ComposerPrimitive.Queue`). Distinct from cancel-and-restart.
2. **A2A multiplex** — extend HoliCode's existing lightweight YAML-frontmatter A2A so that *multiple* sessions can deliver messages to *one* session (a "mailbox" pattern), without breaking the lightweight design.

Both problems share an architectural backbone: **boundary-aware delivery** of asynchronous messages into a session whose state is event-sourced (an append-only log of A2A messages plus a small projection of "current state").

## TL;DR

| Problem | v0.1 PoC | v0.2+ |
|---|---|---|
| User types while agent runs | **Model B (soft interrupt at boundary)** — queue input, deliver at next tool-call/turn boundary; UI shows pending banner | **Model C (pause-resume with checkpointing)** when LangGraph-style backend is in scope |
| Mid-turn injection (VIB-48) | informed by C3.1 below; aim for tool-call boundary delivery | full pause-resume w/ idempotent re-execution |
| A2A multiplex | **add `topic` field only** to existing YAML frontmatter; minimal sender-tags + parent-side filter | optionally add `correlation_group`, `ack_for`, `delivery_id`; an event-sourced sibling-aggregation projection |

**Architectural verdict**: keep HoliCode's A2A YAML protocol *almost* unchanged. The single additive `topic` field unlocks many→one delivery for parents that subscribe to a topic and ignore others. Everything heavier (broker, mailbox service, statechart-driven orchestrator, ack ledger) is v0.2+ if and only if the v0.1 simple form proves insufficient.

---

## 1. The problem with naive queueing

`ComposerPrimitive.Queue` (already specced in VIB-142) handles "user types between turns": queue inputs and deliver them at turn boundary. Adequate when the user is content to wait for a turn boundary.

It is **not** adequate when:

- A turn is long (multi-minute reasoning, big tool sequence) and the user wants to *adjust scope* mid-flight.
- The user spots a wrong direction the agent is taking (a misread spec, the wrong file, a wrong model assumption) and wants to redirect *without* the agent finishing the current turn first and producing wasted work.
- The agent is in a tool-call loop where each iteration is cheap but the turn hasn't ended (e.g. file scans, multi-step reads) — turn-boundary queueing means the queue waits until the entire scan is done.

VIB-48 (mid-turn user input injection) is the implementation issue for this. C3.1 is the research basis.

## 2. Taxonomy of interrupt models

Four primitives in the wild:

| Model | Description | Pros | Cons | Reference impls |
|---|---|---|---|---|
| **A. Hard cancel + restart** | User kills the run; restart from scratch (or queue) | trivial; minimal protocol | lossy; UX regression on every interrupt; compute waste | Vercel AI SDK `stop()`; Open Interpreter Ctrl-C (broken); Anthropic batch cancel |
| **B. Soft interrupt at boundary** | User input is buffered; agent processes it at the next safe boundary (tool-call / reasoning step / turn) | clean state; minimal protocol; predictable | small latency until the next boundary | Cursor 3, Cline `ASK_FOLLOWUP`, Claude Code (proposed inbox-pipe pattern) |
| **C. Pause-resume w/ checkpointing** | Agent pauses at a checkpoint, state persisted; user provides input; node re-executes from start with resume value | production-grade; recoverable; cross-process restart | requires checkpointer + idempotency in pre-interrupt code; "extra-turn" bugs in some impls | LangGraph `interrupt()`, CopilotKit `useInterrupt`, AG-UI interrupt event |
| **D. Queue-only** | Input queued; processed after current turn completes | trivial | not really an interrupt — it's a deferred turn | Claude Code (current), VK `ComposerPrimitive.Queue` |

### What "boundary" means in practice

- **Turn boundary** — easiest. After the agent's response is done, before the next prompt. Default for queueing.
- **Tool-call boundary** — agent is between a tool call and the next LLM step. Most agents have a clean flush point here. **Sweet spot for v0.2.**
- **Reasoning-step boundary** — model pauses between chain-of-thought steps; requires explicit model support (Claude extended thinking exposes step boundaries; OpenAI reasoning models do not in the same way).
- **Bytecode / instruction boundary** — Open Interpreter's signal-flag-then-check model. Fragile; not recommended.
- **Within-node boundary** (LangGraph) — node restarts entirely on resume. Requires idempotency in the pre-interrupt code.

### What v0.1 should ship

- For VK / agent-shell PoC: **Model B at turn boundary** is enough. Buffer user input mid-run; on the next turn the agent's prompt context is "user said X; user *also* said Y". Latency: user feels heard immediately (UI buffers and acknowledges), agent integrates at next turn.
- For v0.2: **Model B at tool-call boundary** lifts responsiveness considerably. Agent's runtime polls the user input buffer between tool calls; if non-empty, flushes the buffer into the prompt before the next LLM call.
- For v0.3 and beyond: **Model C** with checkpointing once the agent-shell has a LangGraph-style executor. Not before.

## 3. Mermaid diagram (a) — interrupt / incorporate flow (v0.1 = turn boundary)

The user types mid-turn; the agent-shell **buffers** the input immediately, gives the user a "queued" acknowledgement, and **drains the buffer at the next turn boundary** — *not* mid-tool-loop. v0.1 ships Model B at the **turn boundary** only; tool-call-boundary draining is the v0.2 evolution and is shown as a separate fragment at the end of the diagram.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Composer as Composer (UI)
    participant Host as Agent-Shell Host
    participant Buffer as MidTurn Buffer
    participant Agent as CLI Agent (Claude Code)
    participant Tool as Tool (e.g. fs.read)

    Note over User,Agent: Turn N — agent is running, mid-tool-loop
    Agent->>Tool: tool_call (read file A)
    Tool-->>Agent: tool_result (A's content)

    User->>Composer: types "actually, ignore A — focus on B"
    Composer->>Host: submit (mid-turn)
    Host->>Buffer: buffer_append({mid_turn_msg, ts})
    Host-->>Composer: ack ("queued for next turn boundary")
    Composer-->>User: pending banner ("Will deliver at next turn")

    Agent->>Tool: tool_call (read file C)
    Tool-->>Agent: tool_result (C's content)

    Note over Host,Agent: v0.1 — DO NOT drain mid-loop
    Agent-->>Host: turn_completed (Turn N ends)
    Host-->>Composer: turn end
    Composer-->>User: "Done with Turn N"

    Note over Host,Buffer: Turn boundary reached — drain
    Host->>Buffer: drain_pending()
    Buffer-->>Host: [{mid_turn_msg}]
    Host->>Agent: open Turn N+1, prompt = "[USER MID-TURN] actually, ignore A...\n<original user follow-up if any>"
    Agent-->>Host: text_message_chunk ("Got it — switching to B")
    Host-->>Composer: stream chunk
    Composer-->>User: live update

    Note over Host,Agent: v0.2 evolution (NOT in v0.1)
    Note right of Host: drain_pending() between tool_result<br/>and next LLM call within a turn —<br/>responsiveness lift, requires the host to<br/>hook the agent's tool loop
```

**Notes on the diagram**:

- v0.1 boundary = **turn boundary** only. The diagram's first drain (after `turn_completed`) is the v0.1 shape. The dashed v0.2 fragment at the end signals the future tool-call-boundary lift.
- The *buffer* is per-session, in-memory at v0.1, persisted to JSONL at v0.2.
- The *prompt inject* takes the form of a system-side annotation prepended to the next turn's LLM-bound prompt; the agent sees `[USER MID-TURN] ...` as if the user typed it as the next message.
- v0.1 trade-off: the user gets **immediate UI acknowledgement** (banner) but the agent only *acts* on the input at next turn. Latency is bounded by the current turn's remaining work. For long turns, v0.2 tool-call-boundary draining is the responsiveness lift (see VIB-48).
- For Claude Code specifically: the proposed `inbox` file / pipe pattern (RFC #27441 in the Claude Code repo) is one way to deliver mid-turn input into a stream-json session — relevant for v0.2's tool-call boundary; v0.1 doesn't need it because the drain happens between turns where the host already controls the next prompt.
- For Cline's `ASK_FOLLOWUP`: the agent invokes a tool that pauses; the user response is a tool result. This is *agent-initiated* — the dual of user-initiated mid-turn injection. Both flows share the same buffer + boundary mechanics; v0.1 only needs the user-initiated path at turn boundary.

## 4. Per-implementation notes (cross-reference table)

| Implementation | Model | Boundary | Maturity |
|---|---|---|---|
| Cursor 3 | B (soft interrupt) | tool-call + worktree isolation | shipping; some focus bugs |
| Claude Code | D + RFC for B | turn-only at present; mid-turn inbox pipe RFC #27441 | v0.1 / RFC |
| Cline (ghost.io / cline) | B + agent-initiated tool pause | tool-call boundary; `ASK_FOLLOWUP` tool | v3.36 stable |
| Open Interpreter | A (hard cancel via Ctrl-C) | bytecode (broken) | known stability issue |
| LangGraph + CopilotKit | C (pause-resume + checkpoint) | within-node | v1.0 production; idempotency caveat |
| AG-UI interrupt | C (protocol-level) | framework-defined | draft (v0.2) |
| Vercel AI SDK | A (`stop()`); some D | message-boundary; resumable streams broken with `stop()` | v0.2 incomplete |
| Anthropic Messages API | A (batch cancel; AbortController stream cancel — hard kill) | none within stream | v1.0 |

### Gotchas worth carrying into v0.1 design

- **Idempotency requirement** for Model C: pre-interrupt code re-executes on resume. If you write a row to a DB before `interrupt()`, that row appears twice on resume. Solution: only do durable side-effects *after* `interrupt()` returns.
- **Input focus loss** during agent runs (Cursor 3) — keep the input field focused even while streaming.
- **Empty turn after resume** (CopilotKit) — validate turn structure on resume.
- **Stream cancel + resumable stream** are not yet compatible in Vercel AI SDK — pick one or the other for v0.1.

## 5. A2A multiplex — extending the YAML frontmatter additively

Current A2A YAML frontmatter (verified from `agent-session-protocol` SKILL):

```yaml
---
a2a_version: "1.0"
invocation_id: "<unique>"
from_session_id: "<sender>"
intent: dispatch | review | harvest | ping | callback
in_response_to: "<original invocation_id>"   # for callbacks
callback_session_id: "<target>"              # optional
status: complete | partial | error           # for callbacks
max_hops: <integer ≥ 0>
---
```

Goal: support *multiple sessions delivering messages to one session* (mailbox pattern) without a broker, without losing KISS, without losing backward compatibility.

### Inspirations (concise)

- **Akka / Erlang OTP** — mailbox is FIFO per actor; ordered per-sender; ack semantics; "let it crash"; idempotency is the receiver's responsibility.
- **Google A2A protocol** (`a2a-protocol.org`) — JSON-RPC 2.0 over HTTP/SSE/gRPC; client/remote asymmetry; task ID + conversation ID for correlation. Native model is 1:1 + chaining, **not** native fan-in.
- **AG-UI events** — `Raw` and `Custom` events carry an optional `source` field; `MessagesSnapshot` lets a joiner bootstrap. Not a mailbox per se but useful for surfacing aggregated streams.
- **MCP Apps + agent mail** (e.g. `Dicklesworthstone/mcp_agent_mail`) — MCP server can be a stateful mailbox broker (FastMCP + SQLite + searchable threads). Useful pattern but heavyweight for v0.1.
- **AionUi multi-CLI aggregation** — leader/teammate model with async polling; not a mailbox per se.
- **XState statecharts** — parallel regions model "wait for N siblings" cleanly; relevant for an orchestrator, not a session protocol.
- **Event-sourcing CQRS** — append-only event log + projections; lightweight version is "per-session message log + small filter projection".

### Proposed v1.1 additions (additive only)

| Field | v0.1 | v0.2+ | Rationale |
|---|---|---|---|
| `topic` (string, optional) | **YES** | — | Sender-applied label; parent filters by topic to fan-in many siblings cleanly. Lightweight: just a string, no broker. |
| `correlation_group` (string, optional) | — | YES | Groups invocations across sessions in a workflow. v0.1 use `topic` for both purposes; split when workflow complexity grows. |
| `delivery_id` (integer, optional) | — | maybe | Monotonic per-sender counter for ordering / gap detection. Akka-inspired. v0.1 deduplication via `invocation_id` + ts is sufficient. |
| `ack_for` (string, optional) | — | YES | Confirm reception of prior `invocation_id` *without* doing work. Useful for timeout detection / heartbeats on long jobs. |
| `from_role` (enum: parent\|sibling\|external\|self) | — | NO | Premature: A2A is symmetric. Encode role in body if needed. |
| `priority` (enum) | — | NO | No scheduler yet. |
| `expires_at` (ISO timestamp) | — | NO | `max_hops` already serves as a budget. Adding time complicates without clear use. |

### v1.1 minimal payload (recommended for the PoC)

```yaml
---
a2a_version: "1.1"
invocation_id: "2026-05-10T14:30:00Z-a1b2"
from_session_id: "<sender>"
intent: callback
in_response_to: "<dispatch invocation_id>"
callback_session_id: "<parent>"
status: complete
max_hops: 0
topic: "vib-146-group-c"     # NEW (optional)
---

<callback body — unchanged>
```

**Backward compatibility**: v1.0 senders continue to work — `topic` is **strictly optional on the wire**. v1.1 receivers MUST tolerate v1.0 senders (no `topic` → bucket as untagged). The `a2a_version` bump exists only to signal that the *receiver convention* has been documented; it does not gate sender behavior. **Recommended convention**: callbacks intended for a fan-in topic SHOULD include `topic`; v1.0 callbacks lacking `topic` are simply not eligible for that fan-in projection.

**Semantics**:

- Sender chooses `topic` per-callback — typically the issue identifier or workflow stream name.
- Parent receiving callbacks `topic`-filters them: `messages.filter(m => m.topic === "vib-146-group-c")`.
- Multiple siblings reporting on the same workflow share the same topic; parent groups by topic for "3 of 3 done" UX (see §5.1 below for the projection contract).

### What the v0.1 implementation actually entails (narrowed claim)

The "no broker, no service" claim is real **at the message-format level** — no new transport, no new persistence, no schema migration on `run_session_prompt`. But "the topic filter is the only new code" understated the consumer-side work. To consume `topic` for fan-in, a v1.1 receiver needs:

1. **YAML front-matter parser**: the existing transport delivers an opaque `prompt` string into the receiving session's chat history. Pulling `topic` out requires parsing the front matter from each callback body (the same parse the receiver already does for `invocation_id`, `in_response_to`, etc. per the `agent-session-protocol` SKILL).
2. **Per-session projection over message history**: walk the session's chat-history log, filter by `topic`, project the current state (see §5.1).
3. **A SKILL update**: `agent-session-protocol` SKILL adds the `topic` field definition + a "Pattern 4: fan-in by topic" example. *This is a documentation change, not a runtime change.*

What is **not** required for v0.1: no new MCP server, no new HTTP endpoint, no new VK DB column, no new index, no broker, no ack ledger.

### 5.1 Projection contract for fan-in (CRITICAL — must be specified, not implied)

`topic` alone does not define a current-state view; an append-only log returns *all* events. The parent's projection must be:

```
current_state(topic T) :=
  walk receiving session's message log in append order, after invocation_id dedupe;
  for each entry with topic == T:
    last_seen[from_session_id] = entry
  → result: map { from_session_id → most-recently-appended callback on T }
```

**Why append order, not `invocation_id` order**: the v1.0 SKILL spec defines `invocation_id` as `<ISO8601-ts>-<4-random-chars>` for *uniqueness* — not as a sender-monotonic sequence. Two callbacks emitted by the same sender within the same timestamp resolution would tie on the timestamp prefix and randomize on the random suffix; lexicographic order over `invocation_id` would not give "later wins". The receiving session's chat-history *append order* is the actual ordered axis (each `run_session_prompt` is appended in the order it arrived at the receiver), and is the right ordering signal for this projection.

**Implications**:

- The aggregation key is `(topic, from_session_id)`. A sender that emits `partial` then `complete` collapses to the latest entry by **append order** — typically `complete`. The example output `[A:complete, B:complete, C:complete]` in §6 is the *projected* view, not the raw event log.
- "Expected siblings" is a parent-side concern, not a protocol concern. The parent knows who it dispatched (it called `start_workspace` for each child and stored their session ids); membership of the topic is "the set of children I dispatched on this topic". The protocol does not enumerate.
- A sibling that crashes and never emits a callback is **absent from the projection**. The parent must compare the projection against its dispatch list to detect missing siblings (and decide retry / mark blocked / proceed with partial results).
- A late callback from a sibling — e.g. a `partial` arriving *after* a `complete` from the same sender on the same topic — would *overwrite* the earlier projection entry under append-order semantics (last-appended wins). If a sender's intent is "complete is final, ignore later partials", the sender should not emit further callbacks after `complete`, and the parent's projection MAY additionally treat any entry with `status=complete` as terminal for that sender (a per-receiver convention, not a protocol rule). If strict sender-side ordering is required by the workflow, encode it in the body or revisit `delivery_id` in v0.2+.
- **Idempotency** still rests on `invocation_id` dedup (existing v1.0 rule); dedupe runs *before* the projection walk so a duplicated callback does not get re-applied. The projection layers *current-state-per-sender* on top of dedup, not in place of it.

This is the actor-mailbox projection in its most minimal form: latest-appended-event-per-actor on a topic, no broker, no new ordering field.

### Why not more, why not now

- A *broker* (MCP Apps server, agent-mail) adds infra cost (a service to run, ack tracking, persistence). v0.1 doesn't need it — `run_session_prompt` + VK's existing message store is the transport.
- A *delivery_id + ack_for* mechanism solves real problems (gap detection, timeout) but only when chains run long enough that timeouts occur. v0.1 chains are short (1 hop). Add when there's real evidence of timeout / out-of-order pain.
- A *correlation_group* helps when one task spawns multiple workflows that themselves spawn workflows. We don't have that complexity yet. Topic fills this slot for v0.1.

### Idempotency: re-affirm the v1.0 rule

The `invocation_id` dedup rule from `agent-session-protocol` SKILL stands unchanged. Receivers MUST drop duplicates. This is the existing "actor-mailbox" property; nothing new is needed for multi-source delivery.

## 6. Mermaid diagram (b) — multi-source A2A delivery topology

Three sibling research sessions report back to one parent on the same workflow topic. Parent aggregates, displays, decides next step. No broker — just `run_session_prompt` and the `topic` filter.

```mermaid
sequenceDiagram
    autonumber
    participant Parent as Orchestrator (Parent session)
    participant SA as Group A (sibling)
    participant SB as Group B (sibling)
    participant SC as Group C (sibling)
    participant Mailbox as Parent's Inbox<br/>(append-only message log)

    Note over Parent: dispatch fan-out (max_hops=1, topic=vib-143)
    Parent->>SA: start_workspace(prompt= A2A dispatch, topic=vib-143)
    Parent->>SB: start_workspace(prompt= A2A dispatch, topic=vib-143)
    Parent->>SC: start_workspace(prompt= A2A dispatch, topic=vib-143)

    par Each sibling executes independently
        SA-->>Mailbox: callback {topic=vib-143, status=complete, body="A done"}
    and
        SB-->>Mailbox: callback {topic=vib-143, status=partial, body="B in progress"}
    and
        SC-->>Mailbox: callback {topic=vib-143, status=complete, body="C done"}
    end

    Note over Mailbox: append-only log,<br/>dedup by invocation_id

    Parent->>Mailbox: query(topic=vib-143)
    Mailbox-->>Parent: [A:complete, B:partial, C:complete]
    Note over Parent: 2/3 complete + 1 partial — wait or proceed?

    SB-->>Mailbox: callback {topic=vib-143, status=complete, body="B done"}
    Parent->>Mailbox: query(topic=vib-143)
    Mailbox-->>Parent: [A:complete, B:complete, C:complete]
    Note over Parent: all complete — proceed to consolidation
```

**Notes**:

- "Mailbox" is logically an append-only event log. Physically in v0.1 it's just the parent session's chat history (each callback is `run_session_prompt` into the parent — already an append-only log by construction).
- The `Mailbox-->>Parent: [A:complete, B:partial, C:complete]` arrow shows the **projected current-state view** per §5.1, not the raw event log. The projection rule is: latest-appended callback per `from_session_id` within the topic (after `invocation_id` dedupe). `invocation_id` is *not* used for ordering — see §5.1 for why append order is the correct ordering signal.
- The consumer-side work in v0.1: parse YAML front matter from each callback body, project per §5.1. No new transport, no new index, no schema change.
- Idempotency: each sibling has a unique `invocation_id`; redeliveries are dropped. This is the existing v1.0 rule.
- Multiple parents can subscribe to overlapping topics without collision — `topic` is sender-tagged, parent-filtered.
- Multi-hop fan-in (sibling → sibling → grand-parent) is NOT addressed by this minimal extension. It works for the common parent-fan-out / siblings-fan-in shape only. For deeper nesting, the v0.2+ `correlation_group` field is the right answer.

## 7. Why this preserves "lightness"

A minimum-viable mailbox extension means the protocol *still*:

- Fits in YAML frontmatter on a chat message — humans can read it.
- **Wire**: requires no broker, no service, no transport change, no DB schema migration. Strictly additive at the message-format level.
- **Consumer**: requires only YAML front-matter parsing (which v1.0 receivers already do for `invocation_id` + friends) plus the projection rule in §5.1. No new infrastructure.
- **Skill**: the `agent-session-protocol` SKILL gains one optional field definition + a "Pattern 4: fan-in by topic" example. Documentation change, not runtime change.
- Bumps `a2a_version` to `"1.1"` only as a marker for the receiver-side convention; v1.0 senders remain valid (no `topic` → bucketed as untagged).

Everything heavier in this space (event-sourcing CQRS, statecharts, ack ledgers, mailbox brokers, `correlation_group`, `delivery_id`, `ack_for`) is properly defended against — none ship in v0.1, and the v0.1 design does not foreclose any of them. They all become *additive* on top of `topic` and the projection rule.

## 8. Recommended actor / event-sourcing distillations (for the design record)

Without losing solution coherence:

- **Per-session mailbox is FIFO by receiver-side append order** (the existing transport already gives this — every `run_session_prompt` arrival is appended to the receiving session's message log in arrival order). `invocation_id` is *not* an ordering key in v1.0/v1.1 — it is a uniqueness/dedupe key only. No need for total ordering across sessions — append order at the receiver is sufficient for the actor-model property.
- **Idempotency by `invocation_id` dedup** — already in the protocol; preserve as v1.1 receivers must continue to dedup. Dedup runs before any projection over the message log.
- **"Let it crash" supervision** — handled at the workspace level (VK lifecycle): a child session that fails reports `status=error`; parent decides to restart, mark blocked, or drop. No new protocol field needed for this — `status=error` already fills the slot.
- **Event-sourced log = chat history itself** — VK already persists each `run_session_prompt` into the receiving session's message log. We're not adding a new log; we're adding a query convention (`topic` filter) over the existing log.
- **Statecharts** — for v0.2+ orchestrators, XState can model "waiting for 3 siblings on topic T" as a parallel state with 3 regions. Not a protocol change — a *consumer* of the protocol. Drop in when complexity warrants.

## 9. Recommendations

### Recommended for agent-shell v0.1 PoC

- **Concurrent input (Model B at turn boundary)**: a small in-memory mid-turn buffer per session, drained at the next turn boundary, prepended to the next LLM prompt as `[USER MID-TURN] ...`. UI shows a pending banner the moment the user submits.
- **A2A multiplex**: bump to `a2a_version: "1.1"`, document the optional `topic` field, update `agent-session-protocol` SKILL with one paragraph + a "Pattern 4: fan-in by topic" example. **No broker, no service, no schema change.**

### Defer to v0.2+

- **Mid-turn injection at tool-call boundary**: the responsiveness lift comes here. Drop in once VK / agent-shell has a concrete tool-iteration loop the host can hook between tool calls. Aligns with VIB-48 implementation.
- **A2A `correlation_group`, `ack_for`** when multi-hop chains or long-running siblings introduce real timeout / aggregation pain.
- **Append-only event projection in VK DB** (`topic`-indexed) for "give me all messages to session X on topic Y" sibling aggregation — only when the in-message-history scan becomes a perf issue.
- **MCP Apps / mailbox broker** wrapper for federated A2A across hosts. Requires a service to run; not v0.1 material.

### SKIP (for now)

- **Hard cancel + restart (Model A)** as the only interrupt model — feels broken; never the v0.1 default.
- **Full LangGraph pause-resume (Model C)** — requires backend rewrite; only when LangGraph is in scope.
- **Per-sender monotonic `delivery_id`** — adds state without clear v0.1 problem to solve.
- **`from_role`, `priority`, `expires_at` fields** — premature; revisit only if concrete need surfaces.

## 10. Open questions / risks to surface

- **VIB-48 cross-link**: this research informs VIB-48's implementation. The v0.1 agent-shell PoC ships Model B at turn boundary; the v0.2 step toward tool-call boundary is the meaningful piece for VIB-48. Worth confirming with the VIB-48 owner that turn-boundary v0.1 is acceptable interim.
- **Mid-turn buffer persistence**: in-memory at v0.1; a session restart drops the buffer. Acceptable for PoC. v0.2 should write to the JSONL session log alongside chat entries.
- **Topic-name conventions**: not standardized in v1.1. Recommend convention `<issue-id>` (e.g. `vib-146`) or `<workflow-id>:<stage>` for richer flows. Document in SKILL update; don't over-formalize.
- **Backwards compat — receivers**: v1.1 receivers must tolerate v1.0 senders (no `topic` field → bucket as untagged). Easy. The reverse is also fine — v1.0 receivers ignore `topic`.

## Sources

### Concurrent input / interrupt UX
- Cursor 3 best practices: https://cursor.com/blog/agent-best-practices
- Cursor 3 agent-first interface (InfoQ): https://www.infoq.com/news/2026/04/cursor-3-agent-first-interface/
- Claude Code RFC #27441 (mid-turn message injection): https://github.com/anthropics/claude-code/issues/27441
- Cline tools reference: https://docs.cline.bot/exploring-clines-tools/cline-tools-guide
- Cline v3.36 hooks: https://cline.ghost.io/cline-v3-36-hooks/
- Open Interpreter — graceful interruption issue: https://github.com/OpenInterpreter/open-interpreter/issues/575
- AG-UI interrupt-aware run lifecycle: https://docs.ag-ui.com/drafts/interrupts
- CopilotKit human-in-the-loop: https://docs.copilotkit.ai/langgraph/human-in-the-loop/interrupt-flow
- LangGraph interrupts: https://docs.langchain.com/oss/python/langgraph/interrupts
- LangChain blog on `interrupt`: https://www.langchain.com/blog/making-it-easier-to-build-human-in-the-loop-agents-with-interrupt
- Vercel AI SDK — stopping streams: https://ai-sdk.dev/docs/advanced/stopping-streams
- Anthropic Messages API streaming: https://platform.claude.com/docs/en/build-with-claude/streaming
- Solmaz — agentic coding tools should give more control over message queueing: https://solmaz.io/agentic-coding-tools-message-queueing

### A2A multiplex / multi-source delivery
- Google A2A protocol: https://a2a-protocol.org/latest/ • https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/
- AG-UI events: https://docs.ag-ui.com/concepts/events
- MCP A2A bridges (Microsoft): https://developer.microsoft.com/blog/can-you-build-agent2agent-communication-on-mcp-yes
- MCP Agent Mail: https://github.com/Dicklesworthstone/mcp_agent_mail
- AionUi multi-agent setup: https://aionui.site/blog/multi-agent-setup-guide/

### Actor / statechart / event-sourcing
- Akka mailboxes: https://doc.akka.io/docs/akka/current/mailboxes.html
- Akka message delivery reliability: https://doc.akka.io/docs/akka/current/general/message-delivery-reliability.html
- Akka actor model for agentic AI: https://pradeepl.com/blog/agentic-ai/akka-actor-model-agentic-ai/
- XState parallel states: https://stately.ai/docs/parallel-states
- XState repo: https://github.com/statelyai/xstate
- Microsoft event sourcing pattern: https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing
- microservices.io event sourcing: https://microservices.io/patterns/data/event-sourcing.html

### Cross-links inside this PoC
- `C1-widgets-basic.md` — basic widgets via MCP elicitation; the agent-side input model
- `C2-widgets-advanced.md` — sandboxing posture for any widget that accepts mid-turn input
- `docs/research/area-d-session-chat.md` — `useInterrupt` summary, AG-UI event vocabulary
- `docs/research/chat-rendering-layer-spike.md` — assistant-ui rendering transport
- HoliCode `agent-session-protocol` SKILL — current A2A v1.0 protocol baseline
- VIB-48 — mid-turn user input injection (implementation issue; this doc is the research basis)
- VIB-142 — composer queue / plan-approval card (related composer behavior)
