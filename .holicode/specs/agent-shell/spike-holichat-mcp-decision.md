# VIB-167 Spike — holichat: own MCP server vs reuse VibeKanban MCP

| Field | Value |
|---|---|
| Issue | VIB-167 |
| Parent | VIB-98 |
| Related | VIB-160 (chat-replacement viability), VIB-166 (extraction blueprint), VIB-168 (A2A coordination), VIB-170 (PeerCallback), VIB-174 (Phase 2 VK live co-drive) |
| Phase | Decision-only spike (docs) |
| Status | spike-complete; awaiting user sign-off |
| Branch | `vk/8165-vib-167-holichat` |
| Base | `feature/agent-shell-poc` @ `2f9bfe274` |
| Out of scope | implementation of any MCP server, VK MCP modifications, domain modeling beyond enumeration |

---

## 1. TL;DR

**Recommendation: Option B — ship `holichat-mcp` as a separate package**,
scoped Phase-1 to **holichat-domain** operations only (deliberately
omitting issue-tracking and workspace-orchestration, which stay on VK
MCP until VIB-166 D2 is revisited).

Why:

1. **The inventory leaves no other coherent answer.** 14 of the 18
   operations a holichat-bound agent could need are **not covered** by
   VK MCP at all (category **c**, see §3). Option A leaves these as
   stringly-typed `WebFetch` calls and silently locks holichat
   permanently downstream of VK.
2. **It is the only option aligned with the user's stated VK migration
   posture** ("gradually moving off of VibeKanban"; VK is a sidecar, not
   the load-bearing dependency). Options A and C both deepen the VK
   dependency at exactly the moment the extraction is meant to loosen
   it.
3. **VIB-168 / VIB-170 already drew the seam.** The pluggable
   `PeerCallback` interface anticipates a holichat-MCP transport for
   holichat-to-holichat A2A; this spike's verdict picks which side of
   the seam owns what.
4. **Namespace collision is manageable.** Claude Code auto-prefixes
   tools as `mcp__<server>__<tool>`, so `mcp__vibe_kanban__create_issue`
   and a hypothetical `mcp__holichat__create_issue` would be distinct
   tools. The discipline cost is in tool descriptions, not naming.
   Phase 1 sidesteps this by not exposing issue-tracking from
   holichat-MCP at all.

**Effort: 2–3 dev-days for the Phase 1 MCP binary (5 tools, stdio
transport, REST forwarder to the holichat backend). +2 dev-days for
Phase 2 (8 more tools). Total to functional parity: ~4–5 dev-days.**

Blocked by VIB-166 extraction landing (the binary lives in the new repo).
The **design** in this spike is unblocked and can inform VIB-170's
`PeerCallback` interface immediately.

---

## 2. Framing reminder

This spike answers a **decision** question, not an implementation one.
The deliverable is opinionated: pick one of A/B/C/D, justify, scope.

Two ends of the spectrum from the issue body:

- **A.** Reuse VK MCP. Holichat ships zero MCP. Holichat-specific ops
  happen via direct HTTP (agent has `WebFetch`).
- **B.** Holichat ships its own MCP (`holichat-mcp`). May or may not
  bridge VK.

Plus the two intermediate forms:

- **C.** Hybrid — holichat-mcp proxies VK MCP so the user only sees one
  MCP entry.
- **D.** No MCP at all; everything via `WebFetch` against both
  backends.

The decision lives in §4. The inventory that drives it is §3.

---

## 3. Operation inventory

Every operation that a holichat-bound agent (Claude / Codex / etc.
running inside a holichat session) might plausibly need. Categorized:

- **(a)** covered cleanly by VK MCP today,
- **(b)** covered by VK MCP **but awkwardly** — works only because
  holichat sessions happen to also be VK workspaces today; breaks the
  moment holichat is standalone or the session isn't a VK child,
- **(c)** **not covered** by VK MCP — the agent has no first-class
  tool and must fall back to `WebFetch` or be silent.

| # | Operation | Cat. | VK-MCP tool today | Notes |
|---|---|---|---|---|
| 1 | Create / read / update / list issues | **a** | `create_issue`, `get_issue`, `list_issues`, `update_issue` | Native fit. VK MCP solves this fully today. |
| 2 | Issue tags + relationships | **a** | `add_issue_tag`, `remove_issue_tag`, `create_issue_relationship`, etc. | Native fit. |
| 3 | Project / workspace / repo / org metadata | **a** | `get_context`, `list_projects`, `list_repos`, etc. | Native fit. |
| 4 | Dispatch a peer agent in a workspace | **b** | `start_workspace_session` (HoliCode dispatch protocol) | Works **because** holichat sessions are currently VK workspaces. If holichat ever runs standalone (D4 candidate "zero coupling"), the agent loses peer-dispatch entirely. |
| 5 | Send a message into a running session | **b** | `run_session_prompt` | Targets VK sessions only. Calling it on a *holichat* session id whose backend is the holichat server (not VK) does not work. This is exactly what VIB-168/170 `PeerCallback` is trying to abstract over. |
| 6 | Cancel an in-flight session | **b** | `update_session` / no direct API | VK exposes cancellation via session-state mutation; holichat has `POST /api/sessions/:id/cancel`. Two endpoints, no shared surface. |
| 7 | Query holichat session state (status, runId, mailbox) | **c** | — | `GET /api/sessions/:id`, `GET /mailbox` (VIB-168). Today: no MCP surface. |
| 8 | Inject a mid-turn message into a holichat session | **c** | — | `POST /api/sessions/:id/pending` (VIB-151 / VIB-168 mailbox). This is the holichat-side `PeerCallback` transport (VIB-170). |
| 9 | Cancel a queued mailbox entry | **c** | — | `DELETE /api/sessions/:id/pending/:pendingId` (VIB-168). |
| 10 | Enumerate holichat sessions (live + historical) | **c** | — | `GET /api/sessions`. VK MCP's session list is VK-scoped. |
| 11 | Search holichat session history (full text) | **c** | — | No endpoint today. Browser uses live event stream; a server-side search index is implied by future work. |
| 12 | Import / replay a VK session as holichat history | **c** | — | `POST /api/sessions` with `vkSessionId`, then the `vk-replay.ts` machinery. REST exists; no agent surface. |
| 13 | Get / update holichat user settings | **c** | — | Settings (VIB-161) live in `localStorage`. No server surface today; if/when settings move server-side the agent should be able to read/write them. |
| 14 | Trigger a web push notification (VIB-165) | **c** | — | The "your other session finished" use case. VIB-165 owns the in-app subsystem; an agent-callable surface would let a peer agent say "ping me when you're done". |
| 15 | Register a scheduler wake-up rule (VIB-171) | **c** | — | Scheduler-as-sender (VIB-168 §4.9). VK has wake-ups but they're broken; holichat's mailbox makes them work. The rule registration itself is a new MCP-shaped operation. |
| 16 | Read holichat mailbox state for a session | **c** | — | `GET /api/sessions/:id/mailbox` (VIB-168). Lets a peer agent see "is my message still queued?". |
| 17 | Read holichat session log (JSONL by id) | **c** | — | The agent might want to read a peer session's log without re-running it. No endpoint today; could be a Phase-2 read-only resource. |
| 18 | Healthcheck / version probe of holichat backend | **c** | — | `GET /api/health`. Trivial but currently invisible to the agent. |

**Inventory total: 18 operations.** Acceptance criterion (≥ 10) cleared
with margin.

**Category tallies:** **(a)** 3, **(b)** 3, **(c)** 12. **Two-thirds of
the operation surface is not covered by VK MCP at all.** Any verdict
that doesn't ship at least *some* holichat-MCP surface for category-(c)
ops accepts a permanent gap.

---

## 4. Architecture comparison

### Option A — Reuse VK MCP only

Agent has VK MCP wired (existing user config). Holichat ships **no MCP**.
Holichat-specific ops happen via `WebFetch` against the holichat backend.

**Pros**
1. Zero new infrastructure inside the holichat repo. Cheapest to
   extract.
2. Existing HoliCode dispatch (`start_workspace_session`,
   `agent-session-protocol`) keeps working unchanged.
3. No namespace collision — single MCP server in the user's Claude
   Code config.
4. Familiar surface for users already running VK side-by-side.

**Cons**
1. **14 of 18 operations have no first-class tool.** The agent must
   reach for `WebFetch` with hardcoded URLs, hand-crafted bodies, and
   no MCP-level discoverability or per-tool ACLs.
2. **Standalone-without-VK is broken by design.** A user who runs
   holichat alone loses *all* issue tracking and *all* peer dispatch —
   the agent has no tools for those domains.
3. **Anti-aligned with VK migration posture.** The user's stated
   strategy is "gradually moving off VK"; this option doubles down on
   VK as the load-bearing MCP indefinitely. Migration becomes
   harder, not easier.
4. **Breaks the VIB-168 / VIB-170 `PeerCallback` symmetry.** A peer
   agent in a holichat session wanting to message *another* holichat
   session has no MCP-shaped primitive; it falls back to `WebFetch`,
   defeating the pluggable-callback abstraction.

**Verdict**: Lazy default. Inventory rules it out — 2/3 of the agent
surface goes dark.

---

### Option B — Ship `holichat-mcp` as a separate package (RECOMMENDED)

Holichat repo includes a `mcp/` package with its own MCP server
(Bun-based, stdio transport). Users configure both MCPs in Claude
Code; tools auto-namespace as `mcp__vibe_kanban__*` and
`mcp__holichat__*`. Phase 1 scopes the holichat-MCP surface to
holichat-domain ops only (no `create_issue` etc. — those stay on VK
MCP until VIB-166 D2 revisits).

**Pros**
1. **Clean separation.** Each MCP owns its domain; namespace prefixes
   prevent confusion at the call site.
2. **Standalone-without-VK works** at least partially (peer dispatch
   inside holichat, mailbox ops, session introspection, notifications,
   history search). Issue tracking gracefully degrades to "user manages
   in VK if they have it" — same as today.
3. **Aligned with VK migration posture.** Holichat becomes
   self-sufficient on its own domain; VK MCP remains as long as VK is
   in the picture and disappears cleanly when the user phases out VK.
4. **`PeerCallback` interface (VIB-170) gets a natural transport** for
   holichat-to-holichat A2A. The VK-MCP impl wraps `run_session_prompt`;
   the holichat-MCP impl wraps `holichat_post_pending`. Same
   interface, two backends, no special cases.
5. **Phase-able**: a 5-tool Phase 1 is enough to validate the
   architecture; Phase 2 expands the surface.
6. **Bun has solid MCP support.** `@modelcontextprotocol/sdk` works on
   Bun today (`bun add @modelcontextprotocol/sdk` per [MCP TS SDK](https://github.com/modelcontextprotocol/typescript-sdk)).
   Bundle weight is small.

**Cons**
1. **Two MCPs to configure** in Claude Code. Onboarding friction
   (one extra config block).
2. **Overlapping-namespace risk** at Phase 2+. If holichat-MCP ever
   adds issue ops (D2 revisit) and the user runs both, the agent
   has `mcp__vibe_kanban__create_issue` and
   `mcp__holichat__create_issue` and must pick. Manageable via
   tool description discipline, not free.
3. **Lifecycle coupling.** The MCP binary spawns and talks to the
   holichat backend over HTTP REST; if the backend isn't running, the
   MCP tools return errors. (Mitigation: stdio-spawned MCP can start
   the backend on demand, but adds complexity. Phase 1 punts:
   backend-must-be-running is the contract.)
4. **Maintenance overhead.** Schema sync between MCP tool definitions
   and backend REST endpoints; version skew possible.

**Verdict**: The only option that closes the category-(c) gap without
inverting the extraction's coupling-reduction goal. **Recommended.**

---

### Option C — Hybrid: holichat-mcp + bridge to VK MCP

Holichat ships its own MCP **and** proxies VK MCP through it. The user
sees one MCP entry; under the hood holichat-mcp re-exposes
`mcp__holichat__create_issue` that forwards to VK.

**Pros**
1. **Single MCP from the user's POV.** One config entry, one
   namespace, no overlap.
2. **Holichat owns the entire agent integration story** end-to-end.
3. **Rename freedom**: VK ops can be re-presented with
   holichat-flavored tool names + descriptions.

**Cons**
1. **Most code, by far.** Full proxy layer over all of VK MCP plus the
   holichat-native ops. Every VK MCP change needs a holichat-mcp
   passthrough update.
2. **Inverts the extraction goal.** VIB-166 wants holichat decoupled
   from VK; this option makes holichat the *critical* dependency for
   VK MCP access — even users who currently run VK alone would have to
   go through holichat-mcp for issue ops. Strictly worse coupling.
3. **Doubled bug surface.** Bugs in either layer manifest as MCP
   failures; debugging spans two codebases (VK MCP, holichat-mcp proxy).
4. **Migration off VK becomes harder.** Every time VK ships a new
   tool, holichat-mcp has to ship a passthrough; if the user wants to
   drop VK, they must first un-bridge.
5. **Confusion at runtime.** Today the user has VK MCP configured.
   Adding a proxy that re-exposes the same tools under
   `mcp__holichat__*` names while VK MCP is still configured means
   two tools per VK op — exactly the namespace ambiguity Option C is
   supposed to avoid.

**Verdict**: Ruled out. Anti-aligned with both extraction goals and
migration posture; carries the highest code-and-maintenance cost.

---

### Option D — No MCP, agent uses `WebFetch` + URLs for both

No MCP server anywhere. Agent uses raw HTTP tools against both
holichat backend and VK backend.

**Pros**
1. **Simplest infrastructure.** Zero MCP code.
2. **Maximum flexibility.** Agent can call any REST endpoint; not
   constrained by pre-registered tool surface.
3. **Trivially extensible.** New backend endpoints become reachable
   the moment they're documented.

**Cons**
1. **Brutal agent UX.** Every operation needs a URL prompt and a
   hand-shaped JSON body. Brittle when shapes change; no
   schema-validated tool surface.
2. **Loses the MCP ecosystem.** Claude Code surfaces MCP tools as
   first-class with discovery, descriptions, JSON schemas, and per-tool
   ACL. Bypassing it discards that machinery.
3. **No per-tool ACLs / audit trail.** Every operation is an opaque
   `WebFetch` from the security standpoint; harder to
   policy-control.
4. **Already de facto rejected.** VK MCP is in use today; the user is
   not going to abandon it for `WebFetch`.
5. **Disregards user direction.** The framing in the issue ("agent
   może mieć podpięte po prostu VibeKanban MCP") presumes some MCP is
   in the picture; Option D removes that premise unilaterally.

**Verdict**: Ruled out. Strict regression on agent UX with no offsetting
benefit beyond infrastructure-simplicity.

---

## 5. Recommendation in detail

**Option B**, with the following Phase-1 scope.

### 5.1 Phase 1 scope (the minimal useful holichat-mcp)

One binary, stdio transport, REST forwarder to the holichat backend.

| Tool | Wraps | Why Phase 1 |
|---|---|---|
| `holichat_list_sessions` | `GET /api/sessions` | Lets a peer agent enumerate current/recent holichat sessions. The first thing any A2A flow needs. |
| `holichat_get_session_state` | `GET /api/sessions/:id` + `GET /api/sessions/:id/mailbox` (VIB-168) | Status, runId, mailbox contents. Lets the agent ask "is the target idle or busy?" before posting. |
| `holichat_post_pending` | `POST /api/sessions/:id/pending` (VIB-168 mailbox) | The **holichat-MCP `PeerCallback` transport**. Replaces `run_session_prompt` for holichat-to-holichat messaging. Returns the `EnqueueAck` shape (VIB-168 §4.8). |
| `holichat_search_history` | new endpoint, `GET /api/sessions/search?q=…` | Lets the agent ground itself in prior holichat conversations. **Adds a new backend route** — small (file enumeration + ripgrep-style scan in v0.1; index later). |
| `holichat_push_notification` | new endpoint, `POST /api/notifications/push` (depends on VIB-165) | The "ping me when you're done" use case. Phase-1 contract: enqueue a notification for a target user/device; VIB-165 owns delivery. **Depends on VIB-165 landing for the storage path; the MCP tool can land with a stub returning `not_implemented` until then.** |

**Five tools.** Two thin REST forwarders (`list_sessions`,
`get_session_state`, `post_pending`), one new endpoint
(`search_history`), one VIB-165-dependent
(`push_notification`).

### 5.2 Phase 2 scope (functional parity)

Add when needed:

- `holichat_delete_pending` (cancel queued mailbox entry; VIB-168)
- `holichat_cancel_turn` (hard-cancel current turn)
- `holichat_register_scheduler_rule` (VIB-171 wake-ups)
- `holichat_get_settings` / `holichat_update_settings` (gated by
  settings moving server-side)
- `holichat_import_vk_session` (kick off VK JSONL replay into holichat)
- `holichat_read_session_log` (read-only JSONL fetch by id)
- `holichat_health` (trivial probe)

### 5.3 Explicit NON-scope for holichat-mcp

**Phase 1 does NOT expose**:

- Issue tracking (`create_issue` etc.) — those stay on VK MCP.
  Revisit when VIB-166 D2 is revisited (currently chosen "A — stay on
  VK project, prefix new issues `[holichat]`"; if D2 ever flips to a
  local-tracker variant for holichat, *that* is when holichat-mcp
  gains issue tools).
- Workspace lifecycle (`start_workspace_session` etc.) — those stay on
  VK MCP. The HoliCode dispatch protocol continues to use VK's
  workspace primitive for now. Standalone-without-VK accepts that
  peer dispatch is unavailable in that mode until a holichat-native
  session-spawn primitive ships (post-extraction, out of scope here).
- Project / repo / org metadata — VK-only concept.

This deliberate omission is what keeps the **namespace collision risk
near zero** in Phase 1. Every tool name in `mcp__holichat__*` is
unique to holichat's domain.

### 5.4 Effort estimate

| Bucket | Effort |
|---|---|
| MCP binary scaffold (Bun + `@modelcontextprotocol/sdk` + stdio transport) | 0.5d |
| 3 REST-forwarder tools (`list_sessions`, `get_session_state`, `post_pending`) | ~1d (~2h each + glue) |
| 1 new backend endpoint + `holichat_search_history` tool | 0.75d |
| `holichat_push_notification` tool (stub if VIB-165 not landed) | 0.25d |
| Unit tests + integration test (spawn MCP, call each tool, assert) | 0.5d |
| Docs (`mcp/README.md`, Claude Code config snippet, dev runbook) | 0.5d |

**Phase 1 total: 2–3 dev-days.** Phase 2 adds ~2 dev-days. Total to
~13-tool functional parity: ~4–5 dev-days.

Blocked by: VIB-166 extraction landing (the binary lives in the new
repo). Soft-blocked by VIB-165 (push notification subsystem) and
VIB-168 (mailbox endpoint) for two of the five Phase-1 tools — both
can ship behind feature gates.

### 5.5 Transport + process choice

- **Stdio transport** for v0.1. Claude Code spawns the binary; one
  process per Claude Code session. Standard MCP pattern. HTTP transport
  deferred until/unless a remote/cloud holichat surface needs it.
- **Separate process** from the holichat backend. The MCP server is a
  thin HTTP-REST client of the backend. Backend stays authoritative;
  MCP is optional. If backend is down, MCP tools return structured
  errors rather than swallowing.
- **Discovery**: holichat backend's URL is the MCP server's only
  required env (`HOLICHAT_API_URL`, defaults to
  `http://localhost:PORT`). Single config knob.

### 5.6 PeerCallback impl shape (informs VIB-170)

`PeerCallback` (VIB-168/170) becomes an interface that holichat backend
calls at drain time to ack peer-agent senders. Two impls:

```typescript
interface PeerCallback {
  // Called when an `agent` source message is drained (delivered to LLM).
  notifyDelivered(sender: PeerRef, in_response_to: string, runId: string, body?: string): Promise<void>;
  // Called when an `agent` source message is rejected (cancelled / quota).
  notifyRejected(sender: PeerRef, in_response_to: string, reason: string): Promise<void>;
}

// Impl #1 (today): VK MCP. Sender is a VK session; callback goes back
// via run_session_prompt with A2A front matter.
class VkMcpPeerCallback implements PeerCallback { ... }

// Impl #2 (Phase 2 — needs holichat-mcp side): holichat-MCP. Sender is
// another holichat session; callback goes back via holichat_post_pending
// with A2A front matter.
class HolichatMcpPeerCallback implements PeerCallback { ... }
```

**The seam is symmetric.** Holichat-mcp's `holichat_post_pending` is
the dual of VK MCP's `run_session_prompt`. Phase 1 lands the *outbound*
side (peer agent INSIDE holichat session calls
`mcp__holichat__post_pending` to message another holichat session);
Phase 2 closes the loop by wiring the holichat backend to invoke
`HolichatMcpPeerCallback` for inbound peer-agent drains.

---

## 6. Forward-compat with parallel work

### VIB-174 (Phase 2 VK live co-drive)

Phase 2 wires holichat's backend to consume VK's WS + REST. The
operations it surfaces are **backend-internal** — holichat backend
talks to VK backend directly. They do **not** show up in the agent's
MCP tool catalog (the agent doesn't reach across the live co-drive
glue; that's the backend's job).

**However**, three operations from VIB-160's coupling map (§4) could
plausibly become MCP-exposed if a peer agent wants to inspect the
co-drive bridge: `holichat_get_co_drive_status` (which VK session is
currently bridged), `holichat_subscribe_vk_events` (debug-only stream
tap), `holichat_pause_co_drive` (lifecycle control). **None are in
Phase 1.** They're plausible Phase 3 additions; nothing in this
recommendation forecloses them.

**Recommendation does NOT lock in design that VIB-174 violates.**
holichat-mcp owns the holichat agent surface; co-drive lives at the
backend↔backend layer and is invisible to the MCP tool catalog.

### VIB-169 / VIB-170 (mailbox + PeerCallback)

The `PeerCallback` interface formalizes the seam this spike depends on.
VIB-170 implements it with VK MCP as the default; this spike's
recommendation specifies the holichat-MCP impl. **The interface is
back-compatible** — adding `HolichatMcpPeerCallback` later doesn't
break VK-MCP-only deployments.

### VIB-166 (extraction blueprint)

This spike's verdict directly populates VIB-166's **D4 row** (holichat ↔
VK runtime coupling): chosen **"VK MCP consumed by holichat agent
during transition; holichat-MCP for holichat-domain ops; standalone
issue-tracking deferred to D2 revisit"**. Neither extreme of D4 ("zero
coupling" or "holichat-as-thin-chat-shell-over-VK-backend") is adopted.

---

## 7. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| **Backend lifecycle coupling** — MCP server needs backend running to function | Medium | Document the contract; MCP tools return structured `backend_unreachable` errors when the REST forwarder fails. Optional v0.2: stdio-spawn MCP can lazily start the backend on first tool call. |
| **Schema drift between MCP and backend REST** | Medium | Generate MCP tool input schemas from the same TS types the backend route uses. Single source of truth. |
| **Namespace overlap if Phase 2 adds issue ops** | Low (Phase 1) → Medium (Phase 2+) | Phase 1 deliberately omits issue ops. Phase 2 adds them only after D2 revisit. Use long, disambiguating tool descriptions ("holichat-local issue tracker" vs "VK-tracked work"). |
| **`PeerCallback` impl coupling** — adding the holichat-MCP `PeerCallback` requires the holichat backend to be able to invoke MCP tools outbound | Medium | Outbound MCP from a server is unusual; in practice the backend would call a *peer's* MCP server. Phase 1 punts: keep `PeerCallback` synchronous and in-process, no MCP outbound. Phase 2 either keeps it that way (peers talk through the user's Claude Code session) or adds a holichat-mcp HTTP transport. |
| **Bun MCP SDK maturity** | Low | The TS SDK works on Bun (per [Bun MCP docs](https://github.com/modelcontextprotocol/typescript-sdk)). Stdio transport is the well-trodden path. |
| **Configuration friction** — user must add a second MCP entry to Claude Code config | Low | Document the one-line config snippet in the holichat-mcp README. Provide a `bun run mcp:install` helper that prints/patches the config. |

---

## 8. Open questions (need user input before Phase 1 execution)

These map roughly to the issue body's "research questions" 1–5, plus
new ones surfaced by this analysis.

1. **Phase-1 tool scope.** Do the five proposed tools
   (`list_sessions`, `get_session_state`, `post_pending`,
   `search_history`, `push_notification`) match user priorities? If
   `push_notification` is too dependent on VIB-165, drop to four and
   add `cancel_turn` or `health`. **Default recommendation: ship the
   five, gate `push_notification` behind VIB-165's landing.**

2. **MCP transport for v0.1.** Stdio (recommended; standard pattern;
   Claude Code spawns the binary) vs HTTP (allows remote/cloud
   holichat). **Default recommendation: stdio for v0.1; HTTP deferred
   until remote/cloud holichat is on the roadmap.**

3. **Process model.** Separate process (recommended; MCP is optional;
   backend authoritative) vs embedded (one process serves both REST and
   MCP stdio). **Default recommendation: separate process.**

4. **Standalone-without-VK story.** Phase 1 leaves issue tracking
   *unavailable* in holichat-only mode (user has no VK MCP, no
   holichat issue tracker either). Acceptable for v0.1, or block on a
   minimal local issue tracker (SQLite/file-based)? **Default
   recommendation: accept the gap; revisit at VIB-166 D2 revisit.**

5. **Namespace overlap policy for Phase 2.** If we ever do add
   `mcp__holichat__create_issue`, do we (a) accept the dual existence
   and disambiguate via descriptions, (b) treat one as a strict superset
   and document the other as legacy, (c) explicitly forbid both being
   configured at once and surface a startup warning? **Default
   recommendation: (a) for now; reconsider if real users get
   confused.**

6. **`PeerCallback` outbound MCP** (Phase 2 question). Should the
   holichat backend ever *call* an MCP tool outbound to ack a peer
   agent, or should that always be the user's Claude Code session
   relaying? **Default recommendation: never outbound from backend.
   Keep MCP one-way (Claude Code → holichat-mcp → backend). Peer ack
   goes back via the same channel the original message came from
   (which means the calling Claude Code session relays the callback —
   matches the existing `run_session_prompt` shape).**

7. **MCP resources vs tools.** Should holichat session history be
   exposed as MCP "resources" (browseable, addressable URIs) in
   addition to (or instead of) `holichat_search_history` as a tool?
   **Default recommendation: tool only for v0.1; resources are a
   Phase-3 ergonomics improvement.**

8. **Discovery of the holichat backend URL.** Single env var
   `HOLICHAT_API_URL` vs auto-discovery (read a lock file from a known
   path). **Default recommendation: env var; document default; add
   auto-discovery only if user demand emerges.**

---

## 9. Pre-decided answers to issue-body research questions

For traceability, mapping the issue body's 5 research questions to where
they're answered:

1. **Operation inventory** → §3 (18 ops, three categories).
2. **MCP server cost** → §5.4 (2–3 dev-days for Phase 1; Bun-based;
   small bundle). Comparison to operating two MCPs side-by-side is
   trivial: the user's Claude Code config gains one block;
   namespace prefixing is automatic.
3. **Coupling implications** → §5.5. Yes, holichat-mcp requires the
   holichat backend to be running. Designed as a thin REST forwarder so
   the failure mode is structured errors, not silent breakage.
4. **Inter-MCP routing** → §5.3 + §8 Q5. Phase 1 deliberately avoids
   overlap by scoping holichat-mcp to holichat-domain ops only. Phase 2
   overlap (if D2 ever flips) is managed by tool description discipline
   and prefixing.
5. **Cross-product use cases** → §5.3. Standalone-without-VK works
   partially in Phase 1 (peer dispatch, mailbox, history search,
   notifications). Issue tracking degrades to "unavailable" until D2
   revisit; explicit and acceptable.

---

## 10. References

### Issue + sibling spikes

- **VIB-167** (this spike) — own MCP vs reuse VK MCP
- **VIB-160** — `.holicode/specs/agent-shell/spike-vk-chat-replacement.md`
  (chat-replacement viability; live co-drive verdict)
- **VIB-166** — repo extraction blueprint (D4 row depends on this)
- **VIB-168** — `.holicode/specs/agent-shell/spike-a2a-coordination-design.md`
  (mailbox + `PeerCallback` interface)
- **VIB-170** — `PeerCallback` implementation (blocked-by VIB-169)
- **VIB-174** — Phase 2 VK live co-drive (parallel; forward-compat
  discussed §6)
- **VIB-165** — web push notifications (gating dependency for one
  Phase-1 tool)
- **VIB-171** — scheduler-as-sender (Phase-2 tool target)

### Repo source touchpoints

- `experiments/agent-shell/server/routes.ts:37-617` — current REST
  surface (11 endpoints) the MCP would forward to.
- `experiments/agent-shell/server/sessions.ts` — session-state authority.
- `.claude/skills/agent-session-protocol/SKILL.md` — A2A protocol
  (sender ack shape, callback semantics).
- `vibe-kanban/CLAUDE.md` § "HoliCode Workflow & Agent Dispatch" —
  current MCP-dispatch conventions.

### External

- [Model Context Protocol — TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [MCP — Build an MCP server (transport guide)](https://modelcontextprotocol.io/docs/develop/build-server)
- [MCP namespace collision discussion](https://github.com/modelcontextprotocol/modelcontextprotocol/discussions/1198)

---

## Appendix A — A2A handoff context

This spike was dispatched from session
`2b98a461-11dc-4016-a59d-8ccfbbdfeb9f` via A2A invocation
`2026-05-16T14:00:00Z-v167`. On completion, the implementing session
sends a callback with `intent: callback`, `status: complete`,
`max_hops: 0`, summarizing PR URL + recommendation + inventory count +
effort estimate + open questions + alignment notes for VIB-160 / VIB-166
/ VIB-168.

---

## Appendix B — User decisions on §8 open questions (2026-05-16)

User-confirmed answers to the 8 open questions in §8. These are the
mandate for Phase 1 holichat-mcp implementation. Where the user overrode
the worker's default, the override is bold.

| # | Question (short) | Decision |
|---|---|---|
| 1 | Phase-1 tool scope (5 tools, gate `push_notification`?) | **Accept default**: ship 5 tools; `push_notification` gated behind VIB-165 (web push notifications) landing. |
| 2 | MCP transport: stdio vs HTTP | **OVERRIDE default**: prefer **Streamable HTTP** as v0.1 default. Stdio remains acceptable as fallback for legacy MCP clients. Rationale: forward-compat with future remote/web holichat deployment without transport switch. |
| 3 | Process model: separate vs embedded | **Accept default**: separate process. |
| 4 | Standalone-without-VK story | **Accept default**: accept the gap; holichat-mcp + VK MCP coexist for issue tracking; revisit at VIB-166 D2. |
| 5 | Namespace overlap policy for Phase 2 | **OVERRIDE default**: option **(b)** — when holichat-mcp lands its own variants of operations VK MCP already provides, holichat-mcp becomes canonical and **VK MCP is documented as legacy / sunset**. Migration path must be documented when Phase 2 begins. |
| 6 | `PeerCallback` outbound MCP (Phase 2) | **Accept default**: never outbound from backend. MCP stays one-way (Claude Code → holichat-mcp → backend). Peer ack relays through the calling Claude Code session per existing `run_session_prompt` shape. **User confirmation**: "if by 'backend' we mean the new chat backend, then yes." |
| 7 | MCP resources vs tools | **Accept default**: tools-only for v0.1. **User architectural clarification**: agent reads session state via MCP tools; web SPA reads via REST/SSE. Two surfaces, one backend. |
| 8 | Discovery of the holichat backend URL | **Accept default + architectural clarification**: env var `HOLICHAT_API_URL` (default `http://localhost:5181`). **User clarification surfaced**: the URL is the SAME endpoint the SPA reads from — three processes (holichat backend, holichat-mcp, browser SPA), one backend; MCP process and SPA both hit the same REST. Env var is just how the MCP process learns the port number. |

### Implementation mandate (derived)

- **Transport**: Streamable HTTP primary, stdio fallback — both wired in the MCP server.
- **Process model**: separate process spawned/managed by Claude Code (stdio) OR connected to (HTTP); never embedded in backend.
- **Tool set**: `list_sessions`, `get_session_state`, `post_pending`, `search_history`, `push_notification` (gated behind VIB-165).
- **Backend coupling**: MCP forwards to `${HOLICHAT_API_URL}/api/...` REST; structured error on backend unavailability.
- **Namespace policy**: prefix `mcp__holichat__*`. No `create_issue` etc. in Phase 1 (defer to VK MCP). When Phase 2 ever adds overlap, document VK MCP equivalent as legacy in tool description.
- **Auth**: none for v0.1 (single-user PoC); pluggable shape for v0.2.
- **Reference**: implementation work captured in follow-up issue (Phase 1 of holichat-mcp) — file under VIB-98 when ready to dispatch. Best landed AFTER VIB-166 extraction since holichat-mcp is a holichat-product feature, not agent-shell-PoC.

### User direction excerpt (verbatim)

> MCP transport ma być lean. Ogólnie wolę http stream ale może studio tez ok. Separate process. ok żeby korzystać w VK issues. 5 dual existence => VK sunset/legacy. 6 — tricky — chyba tak — jeśli przez backend rozumiemy obecny nowy chat backend. 7 — dla agenta oczywiście sesje przez mcp na dziś (dla web client przez api/sse), tak? 8 — znowu chyba nie rozumiem architektury — czy to nie powinien być wspólny ten sam endpoint z którego czytane jest SPA?

