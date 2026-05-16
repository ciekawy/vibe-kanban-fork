# agent-shell live VK co-drive (VIB-174)

Status: **v0.2** — minimal slice landed; iteration ongoing.

## What it does

agent-shell binds to a **running Vibe Kanban session** by URL param
(`?vk-session=<uuid>`) and renders the live chat surface as VK's executor
streams events. No new VK backend endpoints — the integration consumes
VK's existing WebSocket streams (`normalized-logs/ws`,
`execution-processes/stream/session/ws`, `approvals/stream/ws`) and
proxies user actions through VK's REST (`POST /api/sessions/:id/follow-up`,
`POST /api/approvals/:id/respond`).

This is the **co-drive** flavor: VK backend keeps owning workspaces,
executor spawning, approval state, and persistence; agent-shell is the
chat pane. The board, diff viewer, and workspace switcher continue to
live in VK's own UI.

Companion to VIB-159 (read-only history replay): once you've imported a
VK session via `AGENT_SHELL_VK_SESSION_DIR`, you can switch the same
session between "history-only replay" and "live co-drive" purely by
turning the live flag on.

## Enabling

Three env vars:

```bash
# Path to a VK install's sessions tree (typically
# ~/.local/share/vibe-kanban/sessions on Linux). Required for VIB-159
# (history replay) and VIB-174 (live mode) — both share the same probe.
export AGENT_SHELL_VK_SESSION_DIR=$HOME/.local/share/vibe-kanban/sessions

# Base URL of VK's HTTP/WS API. Default VK dev server is :3000.
# Strip the trailing slash; the proxy concatenates paths.
export AGENT_SHELL_VK_API_BASE=http://localhost:3000

# Feature flag. Off by default so a stray API_BASE doesn't silently
# flip a normal install into live mode.
export AGENT_SHELL_VK_LIVE_ENABLED=1

bun run dev
```

When all three are set:
- `GET /api/sessions/:id` returns `vk_live_available: true` for VK rows.
- `POST /api/vk-sessions/:id/follow-up` and
  `POST /api/vk-approvals/:id/respond` proxy to VK REST.
- `GET /api/sessions/:id/events?vk-live=true` attaches the live
  WebSocket consumer after the history replay completes.

When `AGENT_SHELL_VK_LIVE_ENABLED` is unset, the proxy routes return
`503 vk_live_disabled` and the session falls back to VIB-159 read-only
mode.

## How to use it

1. Start VK on `localhost:3000` (or set `AGENT_SHELL_VK_API_BASE`).
2. Start a session in VK via its UI ("New session", pick a workspace).
3. Copy the VK session uuid from the URL or from `GET /api/sessions`.
4. In another tab: open agent-shell with
   `?vk-session=<the-uuid>`. Example:
   `http://localhost:5180/?vk-session=5ec9e5e8-aaaa-bbbb-cccc-ddddeeeeeeee`.
5. agent-shell:
   - Mounts in **live mode** (green "Live VK session" banner up top).
   - Replays the session's history (text + tool calls) from the VK
     JSONL via VIB-159's replay path.
   - Attaches the live consumer; new events stream in as the VK
     executor produces them.
6. Approve / deny prompts surface as inline cards above the cwd banner.
   Click → POST routes through agent-shell to VK.
7. Type a follow-up in the composer + Send. agent-shell POSTs to its
   own proxy, which forwards to VK's `/follow-up`. VK spawns a new
   execution process; agent-shell picks it up via the lifecycle WS
   and streams the response.

## Wire-protocol details

The live consumer (`server/vk-live-consumer.ts`) subscribes to three
VK WebSocket endpoints. Each shares the same three-phase wire pattern
(spike §3 + Appendix A):

1. **Snapshot** — single JsonPatch with `op:"replace"` on the root
   state path:
   - lifecycle stream: `/execution_processes` (map keyed by exec id)
   - normalized stream: `/entries` (`NormalizedEntry[]`)
   - approvals stream: `/pending` (map keyed by approval id)
2. **Ready** — `{"Ready":true}` marker.
3. **Live deltas** — subsequent JsonPatch ops (`add`/`remove`/`replace`)
   applied incrementally.

`NormalizedEntry` → AG-UI translation happens **server-side** in
agent-shell (Bun process), so the browser sees the same AG-UI SSE
stream as in native mode. Spike §10.2 calls this out as the chosen
performance angle.

## Rich tool cards (P0)

The minimal slice ships two enriched renderers:

- **FileEdit** — when `NormalizedEntry.action_type.action === 'file_edit'`,
  the tool card renders the unified diff via a styled `<pre>` with
  `vk-diff-add` / `vk-diff-del` / `vk-diff-hunk` line classes. Pure
  CSS; no diff-rendering library added in v0.2. (The spike noted
  `react-diff-view` as a candidate; we deferred it to keep the
  dependency footprint flat — a v0.3 pass can swap in a real renderer
  if the simple `<pre>` proves insufficient.)
- **AskUserQuestion** — when the action is `ask_user_question`, the
  card renders the question header, body, and option buttons. Selecting
  options + Submit calls through the approval proxy (currently a
  partial wire — see Known Gaps).

All other `ActionType` variants degrade to the generic args/result
preview (VIB-149's `ToolCard`).

## Manual verification

With a running VK instance:

```bash
# Sanity-check the wire shapes against your VK:
bun experiments/agent-shell/scripts/vk-api-probe.ts
```

Then open the agent-shell URL with `?vk-session=<uuid>` and trigger
each path interactively:

| Path | How to exercise | Expected |
|------|------------------|----------|
| Bind | Open `?vk-session=<uuid>` | Green banner; history replays |
| Live event | Submit a turn in VK's own UI | Events stream into agent-shell |
| Follow-up | Type + Send in agent-shell composer | VK runs the next exec process; events stream back |
| Approval | Trigger a tool that requires approval (Bash, etc) | Red approval card appears; Approve/Deny works |
| Cancel | Close the agent-shell tab mid-stream | Server-side `onClose` releases WS handles cleanly |

## Known gaps and follow-up tickets

- **AskUserQuestion submit doesn't have `execution_process_id`** —
  the rich card displays correctly but the Submit button stays
  disabled because the proxy needs the exec id for VK's
  `ApprovalResponse` shape, and our argsJson payload doesn't carry
  it. **Workaround for v0.2**: answer via VK's own UI; agent-shell
  observes the resolution and dismisses the card. **Follow-up**:
  thread the exec id through the Custom event or pull it from the
  pending-approvals snapshot.
- **No Playwright spec** in this PR. The fixture infrastructure for
  a mock VK backend (WebSocket fixture, etc) is substantial; deferred
  to a follow-up. Manual verification covers the same surface.
- **Cohabitation UX** — when bound in live mode, the user can still
  open VK's own UI tab side-by-side and click around. We didn't add a
  "hide VK chat" automation (per dispatch). User can decide their own
  workflow.
- **Inline-diff library** — we picked the simple `<pre>`-class
  approach. If the diff format becomes complex (binary, large files,
  syntax highlighting), `react-diff-view` is the lean next step.
- **Approval timeout behaviour** — VK's `APPROVAL_TIMEOUT_SECONDS`
  is 10 hours; on timeout VK emits a `Denied { reason: 'timed_out' }`
  variant which our consumer surfaces as a Custom event. We do not
  show a countdown in the card (VK's UI doesn't either); follow-up if
  a clock affordance is desired.
- **Settings panel toggle** — the feature is gated on env only in v0.2;
  the spike noted the option of also exposing a settings panel toggle.
  Follow-up: surface a "Enable VK live co-drive" switch under the
  settings panel that persists to localStorage and gates the URL probe.

## Architecture

```
                                                    ┌─────────────────┐
                                                    │   VK backend    │
                                                    │ (crates/server) │
                                                    └────────┬────────┘
                                                             │
                                                             │ WS/REST
                                                             ▼
   ┌──────────────────────────────────────────────────────────────┐
   │  agent-shell server (Bun)                                    │
   │                                                              │
   │    vk-live-consumer.ts                                       │
   │    ├─ lifecycle WS → which exec_id is active                 │
   │    ├─ normalized   WS → NormalizedEntry[] → AG-UI events     │
   │    └─ approvals    WS → pending approvals map                │
   │                                                              │
   │    routes.ts (proxies)                                       │
   │    ├─ POST /api/vk-sessions/:id/follow-up                    │
   │    └─ POST /api/vk-approvals/:id/respond                     │
   └────────────────────────┬─────────────────────────────────────┘
                            │ SSE (existing AG-UI channel)
                            ▼
   ┌──────────────────────────────────────────────────────────────┐
   │  agent-shell browser                                         │
   │    useAgentShellRuntime → reducer → assistant-ui Thread      │
   └──────────────────────────────────────────────────────────────┘
```

## References

- VIB-160 spike: `.holicode/specs/agent-shell/spike-vk-chat-replacement.md`
- Probe script: `experiments/agent-shell/scripts/vk-api-probe.ts`
- VK source (key entry points the consumer leans on):
  - `crates/utils/src/msg_store.rs:27-125` (broadcast buffer)
  - `crates/executors/src/logs/mod.rs:73-241` (NormalizedEntry + ActionType)
  - `crates/utils/src/approvals.rs:8-77` (ApprovalRequest, ApprovalOutcome)
  - `crates/server/src/routes/approvals.rs:21-113` (approvals routes)
  - `crates/server/src/routes/execution_processes.rs:202-260` (lifecycle WS)
  - `crates/server/src/routes/sessions/mod.rs:108-220` (follow-up route)
