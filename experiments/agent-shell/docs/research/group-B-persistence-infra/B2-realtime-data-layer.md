# B2 — Real-Time Data Layer + Backend Stack

**Scope:** transport, persistence, and tracker-integration choices for the
agent-shell PoC (TypeScript / Bun + Hono / React + `@assistant-ui/react` /
AG-UI events over SSE).

**Builds on:** VIB-52 area-e (multi-user platform — ElectricSQL vs Supabase)
and area-f (application shell — NATS vs Redis vs Postgres LISTEN/NOTIFY for
VK proper). This document recalibrates those findings for a single-user,
localhost-first PoC where the operational bar is dramatically lower.

> **TL;DR:** Multiplexed SSE > polling, full stop. In-memory + JSONL is right
> for v0.1. Postgres + (optional) Supabase Realtime **Broadcast** is the
> right v0.2+ persistence/realtime story — *not* ElectricSQL, *not* NATS
> JetStream. Keep ElectricSQL/NATS out of the PoC entirely; they solve
> VK-proper problems agent-shell does not have.

---

## 1. Problem statement — what does agent-shell actually need?

### v0.1 (localhost, single user, single session)

The realtime surface is small and well-bounded:

- **Stream agent CLI output** (Claude Code / Codex stdout, JSON tool-call
  frames) from backend to UI as it arrives.
- **Stream session status** (`spawning` → `running` → `idle` → `exited`) for
  the lifecycle widget.
- **Stream tracker changes** (when a Linear / GitHub / VK issue mentioned in
  chat updates) — at v0.1 this can be polling or even a manual refresh.
- **Persist a JSONL transcript** so a refresh recovers the conversation —
  current plan, fine.

Concurrency profile: **one user, one tab, often one active session at a
time.** Browser keeps a single SSE open; backend has a single subprocess
fan-out per session. There is no fan-out across users. There is no
replay-on-reconnect across sessions. There is no offline.

This is materially different from the VK-proper workload (multi-user,
multi-org, multi-tab, replay-on-reconnect, txid handshakes, RLS) that drives
Areas E/F's recommendations. **Don't import VK's stack — it's
over-engineered for this scale.**

### v0.2+ (multi-session, persistence, optional auth, possibly one shared deployment)

Now the realtime surface grows in two specific ways:

- **Multi-session UI**: a sidebar lists all sessions; each card shows live
  status. The active session view streams the full transcript. Inactive
  sessions still need *cheap* status pings.
- **Reload-and-resume**: if the user closes the tab and re-opens, the UI
  must reconstruct the transcript from disk + reconnect to live tail without
  losing intermediate events.
- **Optionally one shared deployment** (the user's own Coder workspace, or
  a tiny VPS) with maybe 2–5 concurrent humans. Still tiny by VK standards.

The right shape is **one persistent SSE stream per browser tab**, multiplexed
across (a) the active session's events, (b) all visible sessions' status,
(c) tracker change pings. That single stream keeps the connection count low
(relevant under HTTP/1.1's 6-connection-per-origin limit) and centralizes
reconnect logic.

Persistence becomes a real question: JSONL is fine for transcripts, but
session metadata, tracker mappings, and any "list me everything that
happened today" query benefits from a relational store. SQLite is enough at
this scale; Postgres is reasonable if a deployment already has one.

---

## 2. Transport options — comparison matrix

| Option | Wire | Multiplex model | PoC fit | Op cost | Notes |
|---|---|---|---|---|---|
| **Multiplexed SSE** (one stream, `event:` field as topic) | HTTP/1.1 chunked or HTTP/2 | App-level: server emits `event: session-events`, `event: session-status`, `event: tracker-changes` etc. on one stream | **Best fit v0.1 + v0.2** | Trivial — Hono ships `streamSSE` helper for Bun | AG-UI is already SSE-shaped; client uses one `EventSource` and `addEventListener('session-events', …)` per topic |
| Scattered polling | HTTP | None | Acceptable for tracker only (1/min) | Trivial | Wasteful for live agent output (~10–100 events/sec); adds latency; battery cost in browser |
| Per-topic separate SSE streams | HTTP | Multiple `EventSource` instances | Wasteful at PoC | Trivial | HTTP/1.1 6-connection limit becomes painful with multiple tabs; reconnect logic duplicated |
| WebSocket (raw) | TCP upgrade | App-level (frame `topic` field) | Overkill | Low | Bidirectional, but agent-shell's actual upstream messages (user prompts, signals) are infrequent — POST endpoints handle them fine. SSE + POST is simpler. |
| **ElectricSQL** | HTTP shape proxy + Postgres logical repl | Per-shape | **Skip for PoC** | High — adds Electric service + `wal_level=logical` Postgres + `electric_sync` replication role + auth-gated proxy + persistent NVMe storage | Solves replay-on-reconnect for relational state — agent-shell doesn't have that problem; transcripts are append-only JSONL. |
| **NATS JetStream** | TCP/NATS proto | Per-subject | **Skip for PoC** | Medium — adds NATS broker (single Go binary, but still infra) | Area F recommends for VK proper at multi-node scale. Agent-shell at PoC is single-node. In-process EventEmitter / `Bun.broadcastChannel` is enough. |
| **Supabase Realtime (Broadcast)** | WebSocket (Phoenix) | Channels with topic strings | **Optional v0.2+** if you already host Supabase | Medium — full Supabase stack | Broadcast scales to tens of thousands of subscribers without per-subscriber RLS cost. But "drag in Supabase for one feature" is wrong at PoC scale. |
| Postgres `LISTEN/NOTIFY` | Postgres conn | Per-channel | **Skip** for agent stdout | Zero (already have PG) | 8 KB payload cap kills it for tool-call JSON (Area F documents this). Fine for *signals* like "session 42 exited"; not for streaming bodies. |
| Long-poll | HTTP | None | Skip | Trivial | Strictly worse than SSE; no upside on modern browsers/proxies. |

### Wire framing — `event:` is the transport topic; AG-UI lives in `data`

The SSE framing agent-shell adopts:

- `event:` field carries the **transport topic** — `session-events`,
  `session-status`, `tracker-changes`, `system`. This is what the client
  switches on via `addEventListener('session-events', …)` etc.
- `id:` field carries a **single global monotonic event id** — assigned by
  the server's append-only event journal (see §3 / §5), shared across all
  topics on this stream. This is the key that enables resume; see below.
- `data:` field carries the JSON envelope. For `session-events`, the body
  *is* the canonical AG-UI event (`{ type: "TEXT_MESSAGE_CONTENT", … }`,
  etc., from AG-UI's 17-event taxonomy). The AG-UI event type stays inside
  `data.type`; it is **not** lifted into the SSE `event:` field, because
  that field is already in use as the topic discriminator.

This keeps AG-UI's wire shape intact while letting the SSE `event:` field
do double-duty as a transport-level multiplexer.

### Why multiplexed SSE wins for agent-shell specifically

- **AG-UI is already an SSE protocol in practice.** The 17 event types
  (`RUN_STARTED`, `TEXT_MESSAGE_CONTENT`, `TOOL_CALL_*`, `STATE_DELTA`,
  `STATE_SNAPSHOT`, `RAW_EVENT`, `CUSTOM_EVENT`, …) carry `thread_id` and
  `run_id` in their payload, which doubles as session/topic metadata. The
  AG-UI envelope rides inside `data:`; the SSE `event:` field above
  multiplexes the transport topic.
- **One tab → one connection.** HTTP/1.1's 6-per-origin connection limit
  (and HTTP/2's ~100-stream limit per TCP conn — not infinite) means
  scattering separate `EventSource` instances per topic gets painful fast
  under multiple tabs. One stream per tab is hygiene.
- **`text/event-stream` is firewall-friendly.** No upgrade handshake; works
  through every proxy that doesn't buffer chunked responses (the one real
  risk — test ingress before deploy, per Area E's note about Electric SSE
  and Dokploy).
- **Backpressure is honest.** Unlike WebSocket, where you can push faster
  than the client drains, SSE is HTTP — TCP backpressure naturally throttles
  writes.
- **Reconnect is built in — *if* the server keeps a unified journal.**
  `EventSource` sends exactly one `Last-Event-ID` header per connection,
  not per topic. For multiplexed mode this only resumes correctly when the
  server emits a **single global monotonic `event_id` across all topics**
  on this stream and persists them in an append-only journal (see §3
  Persistence and §5 Topology). On reconnect, the server demuxes
  `Last-Event-ID = N` by replaying every journal entry with id > N onto
  the appropriate topic in original order, then resumes the live tail.
  Same pattern as Electric's `(shape_handle, offset)` — reimplemented in
  ~30 lines because there is exactly one shape (the journal).
- **Hono has `streamSSE()` first-class** for Bun — a few lines per endpoint.

### What multiplexed SSE *cannot* do well

- **Bidirectional.** Client → server messages need separate POST endpoints
  (fine — prompts, cancels, file uploads are infrequent and request/response-
  shaped).
- **Binary frames.** Base64-encode if needed; for tool-call JSON this is
  irrelevant.
- **Cross-tab pub/sub.** If two tabs both want the same session's events,
  each opens its own SSE — fine at PoC; if it ever becomes a hot path, add
  server-side fan-out from the session subprocess to all subscribed SSE
  writers.

---

## 3. Persistence options

| Option | v0.1 fit | v0.2+ fit | Cost | Notes |
|---|---|---|---|---|
| **In-memory pub/sub + `events.log` journal + per-session JSONL transcripts** (v0.1) | **Yes** | Partial | Zero | Resume substrate is the unified `events.log` journal (single global monotonic `event_id`); per-session JSONL is a mirrored view for inspection/portability. No SQL queries beyond `tail -f`/grep. |
| **SQLite** (`bun:sqlite`) | Reasonable | **Yes** | Trivial — single file, embedded in Bun | Adds: session metadata, tracker-mapping, search index over transcripts. Keep JSONL for raw transcript bytes; SQLite as the *index* over them. Mirrors what VK does locally. |
| **Postgres** | Overkill | **Yes** if shared deployment | Medium — needs container | Wins only if multi-user / shared deployment is on the v0.2+ table. Otherwise SQLite is strictly simpler. |
| **Postgres + Supabase Realtime (Broadcast)** | Overkill | **OK** if shared deployment AND multi-process | Higher — full Supabase stack | Reasonable for v0.2+ if multi-user, but "do we *need* it?" honestly answers "no" until there's a second backend instance. |
| Postgres + ElectricSQL | No | **Skip** | High | Per VK Area E: shape sync excels for relational, multi-tab, multi-user replay. Agent-shell's data shape is event-log, not relational state-of-the-world. Wrong tool. |

### The unified event journal (resume substrate)

The `Last-Event-ID` resume model in §2 needs a place to live. agent-shell's
journal is deliberately tiny:

- **One append-only `events.log` file per running server instance**
  (JSONL). Every event published onto any multiplexed topic gets a globally
  monotonic `event_id` (process-local counter; on cold start, seed from the
  last id in the file).
- Each line is `{ id, topic, session_id?, payload, ts }`. The `payload`
  field for `session-events` is the AG-UI envelope; for `session-status`
  and `tracker-changes` it is the corresponding small JSON.
- **The per-session JSONL transcripts are derived views**: every
  `session-events` payload is *also* mirror-appended to
  `transcripts/<session_id>.jsonl` for human-readable inspection and
  re-import; the journal is the source of truth for resume.
- On reconnect with `Last-Event-ID = N`, the server scans
  `events.log` for `id > N AND topic ∈ subscribed_topics`, replays them in
  order onto the SSE stream, then keeps the connection live.

The journal is bounded in practice (one user, single process, transcript
sizes are small). v0.2+ can rotate it (one file per day) or replace it
with a `events` SQLite table without changing the wire contract.

### Recommended persistence trajectory

- **v0.1**: In-memory pub/sub + the append-only `events.log` journal +
  per-session JSONL transcripts (mirror). Don't touch a DB.
- **v0.2 single-user multi-session**: promote `events.log` into a
  SQLite `events` table; add `sessions`, `tracker_mappings`, optional FTS
  index. Keep JSONL transcripts as portable artifacts.
- **v0.2+ shared deployment with auth**: Postgres for session/tracker/user
  tables. **Initially do realtime via the existing in-process SSE fan-out**
  (publish events to subscribed SSE writers from the Hono process). Add
  Supabase Realtime Broadcast *only if* a second backend instance is
  introduced and they need to share events — that's the "scale event" that
  justifies it.

---

## 4. Tracker integration abstraction

agent-shell wants a single mental model for "an issue I'm working on"
regardless of whether it lives in Linear, GitHub Issues, Vibe Kanban, or
Jira. This is the pluggable-provider pattern Open WebUI uses for LLM
backends.

### Proposed `IssueTrackerProvider` interface

```ts
export interface IssueTrackerProvider {
  readonly id: 'linear' | 'github' | 'vibe-kanban' | 'jira';
  readonly capabilities: {
    webhooks: boolean;       // can register webhooks
    polling: boolean;        // exposes a list/since API
    realtime: boolean;       // native push (Linear, GH webhooks)
    write: boolean;          // can create/update from agent-shell
  };

  list(opts: { since?: Date; query?: string }): Promise<Issue[]>;
  get(id: string): Promise<Issue>;
  create?(input: CreateIssueInput): Promise<Issue>;
  update?(id: string, patch: UpdateIssuePatch): Promise<Issue>;
  comment?(id: string, body: string): Promise<Comment>;

  subscribe?(handler: (evt: TrackerEvent) => void): Unsubscribe;
  handleWebhook?(req: Request): Promise<TrackerEvent | null>;
}

export type TrackerEvent =
  | { kind: 'issue.created' | 'issue.updated' | 'issue.closed';
      issue: Issue; at: Date }
  | { kind: 'comment.added';
      issueId: string; comment: Comment; at: Date };
```

A normalized `Issue` holds `{ id, providerKey, title, body, status,
assignee?, labels[], url, updatedAt }`. Provider-specific fields (Linear
cycle, GitHub milestone, VK epic) go into a
`providerExtras: Record<string, unknown>` escape hatch.

### Push (webhooks) vs pull (polling) — per provider

| Provider | Push (webhook) | Pull | Recommendation |
|---|---|---|---|
| **Linear** | Yes — `Issue`, `Comment`, `IssueLabel`, `Project`, `Cycle`, `Reaction` | GraphQL with `updatedAt > X` | Webhooks when reachable (shared deployment); pull-on-demand otherwise. Linear SDK is TS-native. |
| **GitHub Issues** | Yes — `issues`, `issue_comment` events | REST with `since=` + `If-Modified-Since` (free, doesn't burn rate-limit budget) | Webhooks if deployment has a public URL; otherwise conditional polling at 1–2 min cadence (Octokit + throttling/retry plugins handle back-off). |
| **Vibe Kanban (MCP)** | No native webhooks today | VK MCP `list_issues` or REST | Pull on demand; the MCP shape works fine. Wrap an SSE feed if VK ever adds one. |
| **Jira** | Yes | REST with JQL `updated > -5m` | Webhooks for shared deployment; JQL polling otherwise. Same shape as GitHub. |

### v0.1 strategy: **pull only**

PoC is localhost. There's no public URL for any provider to webhook to.
Implement `list()` + `get()` for each provider, refresh on demand (when the
user opens the panel) and on a slow timer (every 60s). That's it. The
webhook surface is a v0.2 concern.

### v0.2+ strategy: **push when possible, polling fallback**

When a shared deployment exists with a public URL:

- Each provider exposes `handleWebhook(req)` that validates signature and
  produces a normalized `TrackerEvent`.
- Provider-agnostic `POST /webhooks/:provider` route in Hono dispatches to
  the right provider.
- Emitted events are published onto the same SSE multiplexer under
  `event: tracker-changes`, with `data: { provider, kind, issue, … }`.

Even with webhooks, keep a 5-minute reconciliation poll — webhooks drop,
retries happen, idempotency matters. This is the standard pattern (GitHub
itself recommends "webhooks first + occasional syncs via conditional
requests").

---

## 5. Channel topology

```mermaid
flowchart LR
  subgraph Browser["Browser tab (single user)"]
    UI["@assistant-ui/react chat"]
    SB["Session sidebar"]
    TR["Tracker panel"]
    ES(("EventSource\n/events"))
    UI --- ES
    SB --- ES
    TR --- ES
  end

  subgraph Backend["Hono on Bun"]
    SSE["streamSSE handler\nGET /events"]
    BUS["In-process pub/sub\n(EventEmitter / Bun.broadcastChannel)"]

    subgraph Sources["Event sources"]
      AG["Agent CLI subprocess\n(Claude Code / Codex)"]
      ST["Session lifecycle FSM"]
      WH["Tracker webhook\nor poller"]
    end

    AG -- "AG-UI events\n(stdout JSONL)" --> BUS
    ST -- "status changes" --> BUS
    WH -- "issue.updated, etc." --> BUS

    BUS -- "subscribe(topics[])" --> SSE
    SSE -- "event: session-events\nevent: session-status\nevent: tracker-changes" --> ES
  end

  subgraph Persistence["Persistence"]
    JNL[("events.log journal\n(append-only, global event_id)")]
    JL["JSONL transcripts\n(per session, mirrored from journal)"]
    DB[("v0.2+ SQLite\n- sessions\n- tracker_mappings\n- events table\n- maybe FTS")]
    BUS --> JNL
    JNL --> JL
    JNL -.-> DB
    ST --> DB
    WH --> DB
  end

  subgraph Trackers["External trackers"]
    LIN["Linear"]
    GH["GitHub Issues"]
    VK["Vibe Kanban MCP"]
    JR["Jira"]
  end

  WH -. "webhook (push)\nor poll (pull)" .-> LIN
  WH -. " " .-> GH
  WH -. " " .-> VK
  WH -. " " .-> JR
```

### Channel naming convention

- `session-events:<session_id>` — AG-UI event stream for one session's
  transcript
- `session-status` — fan-out of all session lifecycle changes (sidebar)
- `tracker-changes` — fan-out of all tracker push/poll events
- `system` — backend-wide notices (errors, restarts)

The client subscribes by sending its desired topic list as a query param
(`/events?topics=session-events:42,session-status,tracker-changes`) on the
initial GET. Reconnects send the same plus `Last-Event-ID: <N>`; the server
scans `events.log` for `id > N` filtered by the subscribed topics, replays
in order, then resumes the live tail. Because `event_id` is global and
monotonic across all topics, a single header suffices regardless of how
many topics the client is subscribed to.

---

## 6. Explicit answer: multiplexed SSE > polling?

**Yes. For agent-shell at every scale we care about (v0.1 localhost through
v0.2+ small shared deployment).**

1. **Agent stdout is pushy data.** A single `claude code` invocation can
   emit dozens of AG-UI events per second (TEXT_MESSAGE_CONTENT chunks,
   TOOL_CALL_ARGS, STATE_DELTA). Polling at any cadence either lags
   (cadence > update rate) or wastes CPU/network (cadence < update rate).
   SSE is push, native, free.
2. **The protocol is already SSE-shaped.** AG-UI's reference implementations
   are SSE; `@assistant-ui/react`'s transport layers expect a streaming
   source. Polling here means *building an adapter against the grain* of
   every library involved.
3. **Multiplexing collapses connection overhead.** With three logical topics
   (events, status, tracker), three separate SSE streams = 3 of the
   browser's 6 HTTP/1.1 connections per origin used; with two tabs it's
   painful. One multiplexed stream = 1 connection regardless.
4. **`Last-Event-ID` replay solves "refresh resumes correctly" trivially.**
   Polling has to reinvent this with `since=` cursors per topic; SSE gives
   it for free.
5. **Hono's `streamSSE()` makes server code shorter than polling endpoints
   would be.** No "what's the right cadence per topic" tuning; the source
   pushes when it has data.

The *only* spot polling beats SSE is the GitHub/Linear/Jira tracker fetch
path itself, where polling is the inherent shape (no inbound webhook at
PoC). And even there, the *delivery* of those polled events to the UI is
multiplexed onto the same SSE stream — polling lives only at the provider
edge, never between backend and browser.

---

## 7. Explicit answer: Postgres + (optional) Supabase Realtime OK for v0.2+?

**Yes, with the strong caveat: don't reach for Supabase Realtime until you
actually have multiple backend processes.**

- **Postgres alone is fine for persistence.** Sessions, tracker mappings,
  users, audit log — all bounded relational data. SQLite is enough for
  single-binary; Postgres is the right choice the moment a shared
  deployment exists. ElectricSQL would make sense if agent-shell needed to
  sync *relational state-of-the-world* across many tabs/users with
  replay — it doesn't. Transcripts are append-only event logs, which JSONL
  + SSE handle natively without Electric's machinery. (Per Area E,
  Electric's model — "shape sync of bounded structured multi-table state
  across multiple authenticated members of the same org" — does not match
  agent-shell's data shape.)
- **For realtime fan-out within a single backend process**: an in-memory
  `EventEmitter` / `Bun.broadcastChannel` is enough. One process, all
  subscribers see all events, zero infra.
- **Supabase Realtime Broadcast becomes the right answer only if** v0.2+
  ever runs more than one backend instance and they need to share events.
  At that point, **Broadcast** (NOT `postgres_changes`) is the right
  primitive: it scales to tens of thousands of subscribers without the
  per-subscriber RLS cost that bites VK in Area E. Broadcast-from-Database
  (DB triggers → Realtime topic) is even better if events should fire on
  commit.
- **Do not drag in NATS JetStream** at this scale. Area F recommends it
  for VK proper because VK's `MsgStore` has 100 MB-per-subject retention
  requirements, multi-node clustering ambitions, and ~46 in-process
  publishers. Agent-shell has none of those. NATS is a single Go binary —
  but it's still operational surface, and at PoC scale, replacing an
  in-process EventEmitter with a broker is a regression in simplicity.
- **Do not drag in ElectricSQL** at this scale. Electric requires
  `wal_level=logical`, a privileged `electric_sync` role, an auth-gated
  shape proxy (per `crates/remote/AGENTS.md`), and persistent NVMe storage
  for shape logs. Three new operational concerns to solve a problem
  agent-shell doesn't have.

So: **Postgres yes; Supabase Realtime only if multi-process; ElectricSQL /
NATS skip entirely.**

---

## 8. Decision

### Recommended for agent-shell v0.1 PoC

- **Hono + Bun** backend with `streamSSE()` for a single `/events`
  endpoint. SSE `event:` carries the **transport topic** (`session-events`,
  `session-status`, `tracker-changes`, `system`); SSE `id:` carries a
  **single global monotonic `event_id`** assigned by the journal; SSE
  `data:` carries the JSON envelope (AG-UI event for `session-events`,
  small status/tracker JSON otherwise).
- **In-memory pub/sub** in the Hono process (`EventEmitter` or
  `Bun.broadcastChannel`).
- **Append-only `events.log` journal** as resume substrate: every
  published event is written here with its global `event_id` *before*
  reaching the SSE writer.
- **Per-session JSONL transcripts** mirrored from the journal (one file
  per session) for human-readable inspection / portability.
- **Tracker providers**: `IssueTrackerProvider` interface for **Linear +
  GitHub Issues** at v0.1 (cover the 80% case). VK + Jira at v0.2.
- **Tracker fetch**: pull-only (polling) at v0.1 — no public URL, no
  webhooks.
- **Reconnect**: server resumes from the *single* `Last-Event-ID` header
  by scanning `events.log` for `id > N` filtered by subscribed topics,
  then resumes the live tail.

### Defer to v0.2+

- **SQLite** for session/tracker metadata index AND promotion of
  `events.log` into an `events` table (when multi-session lands).
- **Webhooks** for Linear / GitHub / Jira (when there's a public URL).
- **Postgres** (when shared deployment lands).
- **Supabase Realtime Broadcast** (only if multi-backend-process becomes
  real — which may never happen).
- **Auth** (when "shared deployment" implies non-self users): start with
  single-tenant token; consider Better Auth (per Area E) if it grows.
- **Journal rotation / retention policy** (one file per day, drop after
  N days) once the journal stops fitting in a single file comfortably.

### SKIP (do not adopt)

- **ElectricSQL** — wrong data-shape match (event log, not relational
  sync); high op overhead.
- **NATS JetStream** — over-engineered for single-process PoC; in-memory
  EventEmitter is enough.
- **Postgres `LISTEN/NOTIFY` for agent stdout** — 8 KB payload cap fatal
  for tool-call JSON (Area F documents this).
- **WebSocket as primary transport** — bidirectionality unused; SSE + POST
  is simpler.
- **Per-topic separate SSE streams** — wastes browser connection budget.
- **`postgres_changes`** if Supabase ever does come in — use **Broadcast**
  instead per Supabase's own scaling guidance.

### What agent-shell can avoid by being lighter than VK proper

| VK remote concern | agent-shell PoC equivalent |
|---|---|
| Shape sync + txid handshake | Append JSONL + emit SSE event in the same handler — no handshake needed; the event *is* the confirmation |
| Auth-gated shape proxy | One `/events` endpoint with simple session-id check (or none at v0.1 localhost) |
| `electric_sync` REPLICATION role | None |
| RLS policies | None at v0.1; row-level scoping by `user_id` column at v0.2+ if multi-user |
| Better Auth + Organization plugin | Single-token at v0.2+; full auth deferred |
| 16 shape definitions + generators | A handful of typed event payloads (AG-UI shapes are already defined upstream) |

That is the win: **agent-shell can ship in days, not weeks**, by
deliberately staying inside the SSE-only / single-process / in-memory-pub-
sub envelope until a real scaling pressure appears.

---

## Sources

- [AG-UI overview](https://docs.ag-ui.com/introduction)
- [Master the 17 AG-UI Event Types — CopilotKit](https://www.copilotkit.ai/blog/master-the-17-ag-ui-event-types-for-building-agents-the-right-way)
- [AG-UI + Pydantic AI integration](https://ai.pydantic.dev/ui/ag-ui/)
- [Mastra Studio announcement](https://mastra.ai/blog/agent-studio)
- [Mastra streaming architecture & SSE — DeepWiki](https://deepwiki.com/mastra-ai/mastra/9.6-streaming-architecture-and-sse)
- [MDN — Using server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
- [WHATWG HTML — Server-sent events](https://html.spec.whatwg.org/dev/server-sent-events.html)
- [Phoenix Channels guide](https://hexdocs.pm/phoenix/channels.html)
- [SignalR Hubs & HubContext — DeepWiki](https://deepwiki.com/philippseith/signalr/3.4-hubs-and-hub-context)
- [SSE vs SignalR vs WebSockets in ASP.NET Core (2026)](https://codingdroplets.com/server-sent-events-vs-signalr-vs-websockets-in-asp-net-core-which-real-time-technology-fits-your-net-team)
- [Supabase Realtime concepts](https://supabase.com/docs/guides/realtime/concepts)
- [Supabase Realtime — Postgres Changes scaling caveats](https://supabase.com/docs/guides/realtime/postgres-changes)
- [Supabase — Broadcast from Database](https://supabase.com/blog/realtime-broadcast-from-database)
- [Supabase Realtime benchmarks](https://supabase.com/docs/guides/realtime/benchmarks)
- [ElectricSQL deployment guide](https://electric-sql.com/docs/guides/deployment)
- [ElectricSQL installation requirements](https://electric-sql.com/docs/guides/installation)
- [Hono streaming helper docs](https://hono.dev/docs/helpers/streaming)
- [Hono SSE walkthrough — yanael.io](https://yanael.io/articles/hono-sse/)
- [Bun HTTP streaming + SSE](https://instagit.com/oven-sh/bun/bun-http-streaming-server-sent-events/)
- [LibreChat MCP server config (sse / websocket / stdio)](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/mcp_servers)
- [Open WebUI architecture overview — DeepWiki](https://deepwiki.com/open-webui/open-webui/2-architecture)
- [Open WebUI backend structure](https://deepwiki.com/open-webui/open-webui/2.2-backend-structure)
- [Linear webhooks](https://linear.app/developers/webhooks)
- [Linear API & webhooks](https://linear.app/docs/api-and-webhooks)
- [GitHub webhooks docs](https://docs.github.com/en/webhooks/about-webhooks)
- [GitHub REST API best practices for polling](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
- [WebSockets vs SSE vs Long-Polling vs WebRTC vs WebTransport — RxDB](https://rxdb.info/articles/websockets-sse-polling-webrtc-webtransport.html)
- VK Area E (multi-user platform) — `docs/research/area-e-multi-user-platform.md`
- VK Area F (application shell) — `docs/research/area-f-application-shell.md`
- VK remote crate — `crates/remote/AGENTS.md`
