# HCT-23 — VK-feature-parity audit for personal switchover

| Field | Value |
|---|---|
| Issue | HCT-23 (VK project `b9691f44-d41b-4b48-adf6-e77442f2a4d3`) |
| Phase | Research + concrete gap list — pre-extraction, pre-launch |
| Constraint | Single session, no sub-dispatch, docs-only, ≤2h time-box |
| Today's date | 2026-05-21 |
| Codebase tip | `b3793ad9a` (`fix(agent-shell): add codex+opencode to SUPPORTED_EXECUTORS validator set`) |
| Author | Worker session under A2A invocation `2026-05-21T13:00:00Z-hct23` |
| Output type | Personal-switchover gap list — distinct from public-launch gate (HCT-12) |
| Scoping reference | VIB-52's 6 functional areas (A–F) + VIB-186 V1 cut + VIB-198 strategic synthesis |

## 0. TL;DR

User can already do **~70%** of their daily VK workflow inside HoliChat / agent-shell as of `b3793ad9a`: chat-first surface, mid-turn input, four executors, VK history import + replay, VK live-codrive consumer, HoliCode dispatch via `start_workspace` and `agent-session-protocol`. The remaining **30%** clusters into four blocker buckets and one "would-be-nice" bucket:

- **B1 (Tracker linking)** — HoliChat sessions have no per-session `simple_id` and no issue ID anchor; the orchestrator can dispatch via VK MCP but the chat surface can't render "this session is working on HCT-X" without round-tripping to VK. HCT-24 + HCT-6 cover this.
- **B2 (Git/PR sync)** — no PR/branch surface in `experiments/agent-shell/server/routes.ts:54-915`; no `gh` deep-link, no PR-status pill on a session card. HCT-5 + HCT-17 cover this; HCT-5 is the minimum for switchover.
- **B3 (Harvesting)** — exists as `workspace-harvest` skill (`.github/skills/workspace-harvest/SKILL.md`) but only via MCP tool invocation from inside a child session; no first-class UI surface in HoliChat. **No HCT issue exists for "surface harvest in chat UI" — recommend filing HCT-25**.
- **B4 (Workspace lifecycle dispatch)** — HoliChat has no equivalent of VK's "spawn workspace for this issue" action; user currently dispatches via Claude Code calling `mcp__vibe_kanban__start_workspace`. Acceptable as transitional state; long-term needs HCT-26 (file new) or extension of HCT-7 holichat-mcp.

"Would-be-nice" bucket (B5): preview-proxy, dev-script lifecycle, terminal pane. None blocking; user explicitly de-prioritised preview.

**Bottom line**: filling B1+B2 unblocks personal switchover; B3 is the differentiator vs VK; B4 closes the loop. Estimated **6–9 dev-days incremental** across HCT-5 / HCT-6 / HCT-24 + two new HCT issues (HCT-25 harvest UI, HCT-26 dispatch UI).

---

## 1. Methodology

Audit cross-walks VK's 6 functional areas (VIB-52: `docs/research/area-{a..f}-*.md`) against today's HoliChat / agent-shell at `b3793ad9a`. For each VK feature inside an area:

1. **VK provides** — what the upstream VK surface shipped (per area report or `crates/` survey).
2. **HoliChat status** — file:line evidence from `experiments/agent-shell/` (server routes, web components, shared types).
3. **Gap** — concrete delta needed for personal-switchover, not for public launch.
4. **Priority** — `BLOCKER` (personal use blocked), `HIGH` (significant friction), `MED` (annoying), `LOW` (would-be-nice).
5. **Existing HCT coverage** — issue ID(s) from `mcp__vibe_kanban__list_issues` against project `8587dc79-013e-4b53-9ccb-bbd8ffa65dad`.

User explicit must-haves are projected separately in §3. Surprise gaps in §4 are derived from reading the area reports against current agent-shell state and identifying VK affordances the user is likely to miss but did not list.

**Scope rule**: I claim parity-with-VK only where evidence exists. Where VIB-52 already said "drop / replace" (e.g. Area B board surface, Area F Tauri), I do not list those as gaps — they are intentional non-features per the V1 cut (`spike-oss-mvp-scope.md:209-229`).

**Citations**: `file:line` for every claim. External claims cite the area report file:line, not the original URL (the URLs are already in the area reports).

---

## 2. Coverage table per VIB-52 area

### Area A — CLI Orchestration

| VK provides | HoliChat status (b3793ad9a) | Gap | Priority |
|---|---|---|---|
| 10 executor adapters via `crates/executors/` (`area-a-cli-orchestration.md:17-31`) | 4 adapters: claude, agy/Antigravity, codex, opencode (`experiments/agent-shell/server/spawn-{agy,codex,opencode}.ts`; `executor-registry.ts:1-204`) | Cursor, Copilot, AMP, Droid, Qwen, Kimi missing | **MED** — user runs claude+codex+opencode primarily; agy covers gemini |
| Per-adapter normalized `NormalizedEntry` stream (`area-a-cli-orchestration.md:30-32`) | Per-adapter `{agy,codex,opencode}-transcript.ts` + AG-UI emitter (`agui.ts:1-532`) | None — equivalent surface | **OK** |
| MCP fan-out per executor (`area-a-cli-orchestration.md:26-29`) | Not implemented in agent-shell server (no `mcp_config.rs` analogue) | Per-executor MCP config injection missing | **MED** — user already wires MCP via global Claude config; per-executor selective fan-out useful later |
| Tool-approval gate UI (`area-a-cli-orchestration.md:30`) | `ApprovalCard` rendering exists in `web/components/`; mid-turn input via mailbox (`server/mailbox.ts:1-359`) | None — equivalent surface | **OK** |
| Profile variant system DEFAULT/PLAN/XHIGH (`area-a-cli-orchestration.md:27`) | Not implemented; single profile per executor | Profile variants missing — user can't toggle plan-mode from picker | **LOW** — bypassed via CLI flags; not a daily blocker |
| Model picker UI fed from executor probe (`docs/research/area-a-cli-orchestration.md:11`) | Executor picker landed via VIB-197 (`server/routes.ts:63-66`, `executor-models.ts:1-238`) | None — VIB-197 closed | **OK** |

**Area A switchover-readiness: 75%.** Sufficient for personal use; remaining adapters (Cursor, Copilot, AMP, Droid, Qwen, Kimi) are pluggable contract work (`HCT-4`, `spike-oss-mvp-scope.md:202-205`).

### Area B — Agile Board

| VK provides | HoliChat status (b3793ad9a) | Gap | Priority |
|---|---|---|---|
| Built-in kanban: issues + projects + orgs + members + tags + sub-issues (`area-b-agile-board.md:13-27`) | **Intentionally dropped per V1 cut** (`spike-oss-mvp-scope.md:209-229`, `:329-332`) | None — not a gap; VK community signal (#3416, #2813) validated dropping (`spike-vk-discord-content-synthesis.md:111-127`) | **N/A (by design)** |
| External tracker integration via MCP (`area-b-agile-board.md:30-44`) | **Not implemented**: no `/api/issues`, no GitHub MCP wrapping, no issue rendering anywhere in `web/components/` | GitHub Issues passthrough = HCT-6 (RO + create) | **HIGH** for user — explicit must-have |
| `simple_id` per work item ("VIB-23", "HCT-5") with stable ordering (`area-b-agile-board.md:16`) | **Not implemented**: sessions identified only by UUID; no `simple_id` on the chat surface | Per-session simple-id system = HCT-24 (filed) | **HIGH** for user |
| Workspace = sandbox + multi-repo join (`area-b-agile-board.md:18-25`) | Single-repo cwd per session (`server/routes.ts:68-149`); no multi-repo concept | Multi-repo session deferred to roadmap per `spike-oss-mvp-scope.md:236` | **LOW** for user (single-repo workflow dominates) |
| Tags / labels on items (`area-b-agile-board.md:16`) | Not implemented | Roadmap; tags can hang off issue passthrough (HCT-6) | **LOW** |
| Sort-order / kanban columns (`area-b-agile-board.md:16`) | No board UI exists by design | None | **N/A (by design)** |
| Sub-issues / parent-child (`area-b-agile-board.md:51-54`) | No native concept; HoliCode `agent-session-protocol` covers parent-child between sessions (`.github/skills/agent-session-protocol/SKILL.md`) | Issue-tree rendering missing; protocol exists at A2A layer | **MED** |

**Area B switchover-readiness: 30%.** Two BLOCKERS for the user: external-tracker linking (HCT-6) and per-session simple-id (HCT-24). The board itself is correctly absent.

### Area C — Agentic Runtime Environment

| VK provides | HoliChat status (b3793ad9a) | Gap | Priority |
|---|---|---|---|
| Worktree manager (`area-c-runtime-environment.md:32-49`, `crates/worktree-manager/`) | **Intentionally not auto-created per V1 cut** (`spike-oss-mvp-scope.md:163-173`); single cwd per session | Opt-in worktree toggle = HCT-8 (filed) | **HIGH** for user — claimed differentiator |
| Git operations: diff, hunks, branch ops (`area-c-runtime-environment.md:32-49`) | **Not implemented in agent-shell** — git work happens inside the executor (e.g. claude code) | Git-status pill, branch-aware session card missing | **HIGH** for user |
| Preview proxy with `bippy_bundle.js` + click-to-component (`area-c-runtime-environment.md:42-44`) | **Not implemented** — no `/preview/`, no `crates/preview-proxy` analogue | Preview server pane missing | **LOW** per user direction — "Previews ... secondary" |
| Per-project setup/cleanup/dev scripts (`area-c-runtime-environment.md:45-46`) | **Not implemented** — no analogue of VK's `update_setup_script` / `update_dev_server_script` / `update_cleanup_script` MCP tools | Scripts lifecycle missing — user can't bootstrap a session via "install + warmup" hooks from the chat UI | **MED** — currently scripted via Coder template + shell |
| Terminal access (xterm.js + node-pty) (`area-c-runtime-environment.md:46-49`) | **Not implemented** — no terminal pane in `web/components/` | Terminal pane missing | **LOW** — user runs terminal externally; integrated terminal is "nice-to-have" per Brett@Brand.ai Discord ask (`spike-vk-discord-content-synthesis.md:193`) |
| Container/devcontainer isolation (`area-c-runtime-environment.md:200-210`) | **Not implemented** in HoliChat; isolation owned by Coder workspace boundary | Coder-runtime delegation already in place outside HoliChat (per user infra); HoliChat doesn't need to replicate | **N/A** |

**Area C switchover-readiness: 35%.** One BLOCKER (git-status surface), one HIGH (worktree opt-in still TODO under HCT-8), and several LOW.

### Area D — Session Chat UI

| VK provides | HoliChat status (b3793ad9a) | Gap | Priority |
|---|---|---|---|
| Streaming chat with markdown + code highlighting + thinking + tool cards (`area-d-session-chat.md:14-78`) | Full assistant-ui + AG-UI surface (`server/agui.ts:1-532`, `web/components/MessageList.tsx`, `ToolCard.tsx`, `ThinkingDetails.tsx`) | None — full parity (better diff/perf per VIB-52 verdict) | **OK** |
| Mid-turn user input ("don't stop the agent, just tell it more") | Mailbox + senders + pending queue (`server/mailbox.ts:1-359`; `routes.ts:684-744`) | None — VK lacks this first-class (`area-d-session-chat.md:218-228`); HoliChat strictly ahead | **OK (better)** |
| Tool approval cards | Mid-turn approval via mailbox + ApprovalCard component | None | **OK** |
| Branching / forking a chat (`area-d-session-chat.md:42-44`) | Not first-class; sessions can be created from a VK session replay (`vk-replay.ts:1-472`) but no UI branch primitive | Branch-from-message missing | **MED** — VK lacks this too; `Steph` Discord ask (`spike-vk-discord-content-synthesis.md:161`) wishes for it |
| Diff viewer for file edits | Tool-card rendering covers it; specific diff view depends on executor formatting | Quality varies per executor; no dedicated diff component | **MED** — usable today |
| Context-usage gauge | `ContextUsageGauge.tsx` + `server/context-usage.ts:1-104` | None | **OK** |
| Edit-and-rerun previous prompt | Not implemented in `web/components/Composer.tsx` | Edit-prior missing | **LOW** — workaround = new prompt with quoted intent |
| Mobile responsive chat layout | Responsive Tailwind layout (per `web/` survey + VIB-189 polish) | Not validated personally for current cut | **LOW** |
| VK history import + replay | Full surface: `vk-sessions.ts:1-555`, `vk-replay.ts:1-472`, `routes.ts:151-311`, supports VK-codrive consumer (`vk-live-consumer.ts:1-851`) | None — strictly ahead of VK | **OK (better)** |

**Area D switchover-readiness: 90%.** This is HoliChat's strongest area by design; the chat surface IS the product (`spike-oss-mvp-scope.md:19-25`).

### Area E — Multi-User Platform

| VK provides | HoliChat status (b3793ad9a) | Gap | Priority |
|---|---|---|---|
| ElectricSQL shape-sync, JWT auth, orgs/projects/members, RLS (`area-e-multi-user-platform.md:42-87`) | **Intentionally local-only per V1 cut** (`spike-oss-mvp-scope.md:222-228`) | None — V1 is single-user | **N/A (by design)** |
| Per-user / per-tenant access control | None — `localhost`-only HTTP, no auth (`server/env.ts:1-245`, no auth middleware in `routes.ts`) | None for personal use; V2 codrive inherits VK's auth | **N/A** |

**Area E switchover-readiness: N/A.** Personal use = single-user; correctly absent.

### Area F — Application Shell + Plumbing

| VK provides | HoliChat status (b3793ad9a) | Gap | Priority |
|---|---|---|---|
| Tauri desktop wrapper + native notifications (`area-f-application-shell.md:95-126`) | Intentionally dropped per VIB-52 + V1 cut (`area-f-application-shell.md:117-126`); PWA path planned via HCT-14 | None — dropped by design | **N/A (by design)** |
| `MsgStore` JSON-Patch pub/sub (`area-f-application-shell.md:14-21`) | SSE channel (`server/sse.ts:1-106`, `routes.ts:312-606`) + AG-UI emitter | None — equivalent surface, simpler shape | **OK** |
| `ts-rs` Rust↔TS type bridge (`area-f-application-shell.md:14-21`) | N/A — HoliChat is TS end-to-end | None | **OK** |
| Frontend draft persistence (composer scratch) (`area-f-application-shell.md:82-89`) | Per-session in-memory mailbox; no localStorage composer-draft yet | Composer draft persistence missing per VIB-189 Amendment 8 (`spike-vk-discord-content-synthesis.md:191-192`) | **MED** — annoying on disconnect |
| App routing (TanStack Router / Vite) | Vite + React routing (per `vite.config.ts`, `web/main.tsx`) | None | **OK** |
| Auto-update via npx-published binary | `npx`-style packaging — not yet, but HCT-10 (CI) covers (`spike-oss-mvp-scope.md:355-358`) | Packaging-for-personal-install missing today; user runs from this worktree | **MED** — daily blocker only on a clean machine |

**Area F switchover-readiness: 70%.** Composer-draft persistence and `npx` packaging are the live gaps.

---

## 3. User explicit must-haves (per 2026-05-21 dispatch)

### M1 — Git PR sync / linking

- **Current state**: agent-shell has zero PR surface. Routes in `server/routes.ts:54-915` cover sessions, mailbox, VK passthrough, and approvals — nothing PR-shaped. No `gh` invocation anywhere; no PR-status pill on session cards in `web/components/`.
- **VK provides**: PR creation via MCP, PR-status badges on workspaces, automatic PR linking when a session ships work.
- **Gap**: no `gh pr create` slash command in composer; no PR-state polling on a session; no PR-URL surfacing in session metadata.
- **Concrete next-action**: ship HCT-5 (`gh` CLI integration: deep-link + `/pr` command). Scope: composer slash-command `/pr` runs `gh pr create --fill` in the session cwd, captures URL into session metadata, renders a clickable PR pill in the session-list and chat header. ~1 dev-day per `spike-oss-mvp-scope.md:251`.
- **Switchover priority**: **BLOCKER**. User cannot run the daily "session ends → PR opens → review → merge" loop inside HoliChat without this.

### M2 — Issue linking

- **Current state**: no `/api/issues`, no issue rendering, no link between a session and an external tracker item. Users dispatch via `mcp__vibe_kanban__start_workspace` from outside but the agent-shell UI shows only session UUIDs.
- **VK provides**: native `link_workspace_issue` MCP tool, sub-issue display, issue-status sync with parent.
- **Gap**: pluggable issue-tracker layer (GitHub Issues primary; VK MCP secondary for users still on VK).
- **Concrete next-action**: ship HCT-6 (Optional GitHub Issues passthrough — RO + create, behind settings toggle). Scope per `spike-oss-mvp-scope.md:225` + Amendment 1 (`spike-oss-mvp-scope.md:567-577`): list open issues from a configured repo; `/issue` slash-command creates one; session can declare a linked issue ID (free-form, no schema enforcement at first). ~2 dev-days.
- **Switchover priority**: **BLOCKER**. User explicitly named this and recently codified the issue-tracker provider pattern (per `.github/skills/issue-tracker-github-issues/`).

### M3 — Harvesting

- **Current state**: HoliCode `workspace-harvest` skill exists at `.github/skills/workspace-harvest/SKILL.md` — but it's a child-session capability invoked via Claude Code calling `mcp__vibe_kanban__list_sessions` + `mcp__vibe_kanban__get_execution`. There is **no first-class harvest UI in HoliChat**.
- **VK provides**: VK doesn't really do this either — VK's "workspaces page" lists sessions but doesn't aggregate cross-session outputs. **This is genuinely HoliChat's differentiator-by-skill.**
- **Gap**: surface in HoliChat's UI to (a) see status of N parallel sessions, (b) ask "what did sibling sessions produce?", (c) trigger consolidation. The skill exists; the surface doesn't.
- **Concrete next-action**: **File new HCT-25 — "Surface workspace-harvest in HoliChat session list"**. Scope: a "Harvest siblings" composer action that runs the skill against the current session's parent (or `topic` per `agent-session-protocol` v1.1) and renders the consolidated report inline. Skill already encodes the protocol (`.github/skills/agent-session-protocol/SKILL.md` Pattern 4). UI-only work + thin server route. ~2 dev-days.
- **Switchover priority**: **HIGH**. User said this is a differentiator they want to lean on; without UI surface it stays implicit-only.

### M4 — Preview server à la VK

- **Current state**: no preview proxy, no `/preview/{session}/...` routing, no dev-server lifecycle in agent-shell.
- **VK provides**: per-task preview iframe with bippy instrumentation (`area-c-runtime-environment.md:42-44`).
- **Gap**: preview pane absent.
- **Concrete next-action**: defer per user explicit direction ("Previews to jest troszeczkę wtórne"). If filed later: HCT-N — "Dev-server lifecycle + preview proxy", depends on a setup/cleanup/dev-script primitive (currently absent — see §4.G2). Pre-req for the preview iframe; ~5 dev-days end-to-end.
- **Switchover priority**: **LOW** (user-de-prioritised). Personal workflow handles dev-server via terminal.

---

## 4. Surprise gaps (things the user might miss but didn't list)

Beyond M1–M4, here are concrete VK affordances I think the user will notice missing within the first week of full switchover:

### G1 — Session list / "what's running right now?" view

- **Current state**: `GET /api/sessions` (`routes.ts:151-232`) returns sessions but the web UI's `SessionPicker.tsx` is a launcher, not a status board. There is no "all my sessions across all repos with their current state" page comparable to VK's workspaces tab.
- **Why it'll hurt**: VK trained the user to glance at a board to see what's in-progress. HoliChat without a session-list page = "where's my context across N parallel agents?" friction.
- **Recommended next-action**: extend the existing session picker into a session-list panel with running/idle/done badges, last-message preview, linked-issue (after HCT-6), and PR pill (after HCT-5). **Can fold into HCT-11** (README positioning) as the implementation that proves the comparison-table claim, OR file as **HCT-27**.
- **Priority**: **HIGH** — first thing user will reach for and miss.

### G2 — Setup-script / dev-script / cleanup-script declarative project config

- **Current state**: no project-level config file in HoliChat. Each session uses its `cwd` as-is. No analogue to VK's `update_setup_script`/`update_dev_server_script`/`update_cleanup_script` MCP tools or to the SHAH `.vibe_kanban/settings.jsonc` community proposal (`spike-vk-discord-content-synthesis.md:142`).
- **Why it'll hurt**: user runs Coder + dokploy + Traefik (per `spike-vk-discord-content-synthesis.md:441-443`); session bootstrap currently happens at the Coder-template level. Inside a HoliChat session, "I want pnpm install + dev server + log tail" is manual.
- **Recommended next-action**: **file HCT-28 — `.holichat/project.{yaml,jsonc}` declarative project config**. Phase 1: setup-script + dev-script hooks per cwd. Phase 2: cleanup-script + parallel-setup. Scope from SHAH community proposal. ~3 dev-days.
- **Priority**: **MED** — the Coder template fills most of the gap today; this matters when running on a "fresh" laptop without Coder.

### G3 — Cost / spend visibility per session

- **Current state**: token-usage gauge exists (`context-usage.ts:1-104`) but no per-executor spend, no per-session $ total, no "today across all executors" header.
- **Why it'll hurt**: cost anxiety is a category-level top-3 user concern in the broader VK cohort (`spike-vk-discord-content-synthesis.md:349-361`). User running multiple parallel sessions on opus + codex high-reasoning will want this within a week.
- **Recommended next-action**: implement VIB-189 Amendment 6 + VIB-190 Refinement C — per-task cost ceiling + per-executor spend breakdown (`spike-vk-discord-content-synthesis.md:377-379`). **File as HCT-29** if not already covered by a HOL-* issue.
- **Priority**: **MED** — slow-burn pain; first week without it is fine, by week 4 the user will be annoyed.

### G4 — Workspace dispatch from the chat UI (not via Claude calling VK MCP)

- **Current state**: HoliChat sessions are local-only. To dispatch a child session into a separate workspace ("go work on HCT-X in parallel"), the user currently routes through a Claude Code session calling `mcp__vibe_kanban__start_workspace`. There's no `/dispatch` slash-command and no orchestrator UI in agent-shell.
- **Why it'll hurt**: half the user's workflow is "I'm in HoliChat, I want to spawn 2-3 parallel children on related issues" — this currently means typing into Claude rather than into the HoliChat composer.
- **Recommended next-action**: **file HCT-26 — "Composer dispatch slash-command (`/dispatch <issue-id>`) → start child session"**. Scope: `/dispatch HCT-X` resolves issue via the active tracker provider, prepares an A2A dispatch front-matter, calls into the configured backend (VK MCP today, holichat-mcp tomorrow), and renders a child-session pill in the parent chat that proxies status updates via `agent-session-protocol` callbacks. ~3 dev-days. Tightly coupled to HCT-7 (holichat-mcp Phase 1).
- **Priority**: **HIGH** — closes the loop between the chat surface and the HoliCode dispatch protocol. Without it, HoliChat is "the chat" but not "the orchestrator's cockpit" — and that gap is the same one mickmister/HearmemanAI/SHAH externally built tools to fill in VK (`spike-vk-discord-content-synthesis.md:104`).

### G5 — Notification on session completion (push / desktop / browser)

- **Current state**: `pushNotification` exists in HoliCode skill set (`.holicode/scripts/` references) but agent-shell does not emit browser-side notifications when a session finishes its turn while the tab is backgrounded.
- **Why it'll hurt**: VK Tauri shipped native notifications; user is migrating off Tauri (correctly), but PWA Web Push isn't there yet.
- **Recommended next-action**: HCT-14 (PWA / mobile-app-install banner) already covers PWA install; **extend HCT-14 acceptance criteria to include browser notification on `RunFinished` / `RunError`**. ~0.5 day.
- **Priority**: **MED** — most annoying when running long codex high-reasoning sessions in the background.

### G6 — Cross-executor session import (e.g. resume a codex session as opencode)

- **Current state**: session state is keyed per-executor (`sessions.ts:1-222`) and not cross-portable. VIB-197 explicitly defers mid-session executor switching (`spike-executor-picker.md:31-57`).
- **Why it'll hurt**: rarely. Once or twice when one executor's CLI fails mid-session and the user wants to resume elsewhere.
- **Recommended next-action**: defer. Roadmap item; not personal-switchover-blocking.
- **Priority**: **LOW**.

---

## 5. HCT-N cross-reference table

For each identified gap, the existing HCT issue covering it OR the recommended new HCT.

| Gap ID | Description | Existing HCT | Status | Recommend new HCT? |
|---|---|---|---|---|
| **M1** Git PR sync | `gh` CLI deep-link + `/pr` command | **HCT-5** | To do (priority `low` — **bump to `high`**) | No — bump priority |
| **M1+** Inline PR review | diff + comments in chat | HCT-17 | To do (`high`) | No — covered |
| **M2** Issue linking — GitHub | RO + create from chat | **HCT-6** | To do (`medium` — **bump to `high`**) | No — bump priority |
| **M2** Per-session simple-id | "HCS-N" or similar for HoliChat-without-issues | **HCT-24** | To do (`medium`) | No — covered |
| **M2+** Forgejo passthrough | self-host alt to GH | HCT-18 | To do (`low`) | No — defer |
| **M3** Harvest UI surface | composer action + report panel | **none** | — | **YES — file HCT-25 "Surface workspace-harvest in HoliChat session list"** |
| **M4** Preview server | preview proxy + iframe | **none** | — | Defer per user; **file HCT-30** as roadmap stub once dev-script primitive lands |
| **G1** Session list page | running/idle/done dashboard | partial (HCT-11 covers comparison; not implementation) | — | **YES — file HCT-27 "Session list panel with status, linked issue, PR pill"** |
| **G2** Project config | `.holichat/project.{yaml,jsonc}` | **none** | — | **YES — file HCT-28 "Declarative project config + setup/dev/cleanup scripts"** |
| **G3** Cost / spend visibility | per-executor + per-task | **none in HCT** | — covered by HOL-661 strategically (per `spike-strategic-next-steps-2026-05-20.md:107`) | **YES — file HCT-29 "Per-executor + per-task cost surface"** (or link to HOL-661) |
| **G4** Composer dispatch slash | `/dispatch <issue-id>` → child session | **none** | — | **YES — file HCT-26 "Composer `/dispatch` → child workspace + A2A status pill"** |
| **G5** Notifications | browser push on RunFinished | HCT-14 (extend) | To do (`medium`) | No — extend ACs |
| **G6** Cross-executor resume | mid-session executor switch | none (explicitly deferred per VIB-197) | — | No — roadmap |
| **HCT-22** Decouple chat from MCP | standalone-then-orchestrate | **HCT-22** | In progress (`medium`) | No — covered |
| **HCT-20** Git-repo decoupling | run sessions in any directory | **HCT-20** | To do (`high`) | No — covered |
| **HCT-21** MCP-vs-CLI-wrapper | alternative packaging of holichat-mcp | **HCT-21** | In progress (`medium`) | No — covered |
| Worktree opt-in | composer toggle | **HCT-8** | To do (`high`) | No — covered |
| holichat-mcp Phase 1 | 5 tools, stdio | **HCT-7** | To do (`high`) | No — covered |
| Pluggable executor | formal API | **HCT-4** | To do (`high`) | No — covered |

**New HCTs to file (count: 4 must, 1 nice-to-have, 1 defer-stub)**:
- HCT-25 — Surface workspace-harvest in HoliChat session list (M3)
- HCT-26 — Composer `/dispatch` slash-command → child workspace + A2A pill (G4)
- HCT-27 — Session list panel with status, linked issue, PR pill (G1)
- HCT-28 — Declarative project config (`.holichat/project.{yaml,jsonc}`) + setup/dev/cleanup scripts (G2)
- HCT-29 — Per-executor + per-task cost surface (G3) [if not already filed under HOL-661]
- HCT-30 (defer-stub) — Dev-server lifecycle + preview proxy (M4 / G2 pre-req)

Priority bumps needed on existing HCT issues:
- **HCT-5** `low` → `high` (PR sync is a personal-switchover BLOCKER per §3.M1)
- **HCT-6** `medium` → `high` (issue linking is a personal-switchover BLOCKER per §3.M2)
- **HCT-14** keep `medium`, **extend ACs** to include browser notifications on RunFinished (per §4.G5)

---

## 6. Recommendation — ordered punch-list for personal switchover

Ordered from "blocks daily use" to "would-be-nice". Effort estimates assume one focused dev-day per S-bucket, two per M-bucket.

### Tier 1 — Blocker (must land before personal switchover; ~6 dev-days)

1. **HCT-5** — `gh` CLI integration: `/pr` composer command + PR-URL pill on session card. *S, ~1 day.* Bump to `high`.
2. **HCT-6** — Optional GitHub Issues passthrough (RO + create from chat). *M, ~2 days.* Bump to `high`.
3. **HCT-24** — Per-session simple-id (e.g. `HCS-N` for HoliChat-Session-N). *S, ~1 day.*
4. **HCT-26 (new)** — Composer `/dispatch <issue-id>` slash-command + A2A status pill. *M, ~2 days.* Depends on HCT-7 (holichat-mcp Phase 1) or VK MCP fallback.

**At end of Tier 1**: personal workflow loop closes — open issue in HoliChat → `/dispatch` child session → harvest sibling output → `/pr` from parent → continue.

### Tier 2 — High (closes feature gaps that VK trained the user on; ~4 dev-days)

5. **HCT-25 (new)** — Surface workspace-harvest in HoliChat composer. *M, ~2 days.* Skill exists; UI surface missing.
6. **HCT-27 (new)** — Session list panel with running/idle/done badges + linked-issue + PR pill. *M, ~2 days.* This is the "where's everything?" view.
7. **HCT-8** — Opt-in worktree composer toggle. *S, ~1 day.* Already filed `high`.

**At end of Tier 2**: HoliChat reaches feature parity with how the user *currently uses* VK. Switchover is sticky, not just functional.

### Tier 3 — Medium (rounds out the orchestrator's cockpit; ~5 dev-days)

8. **HCT-7** — holichat-mcp Phase 1 (5 tools, stdio). *M, ~3 days.* Already filed `high`. Unblocks HCT-26 standalone-mode.
9. **HCT-28 (new)** — Declarative project config + setup/dev/cleanup scripts. *M, ~2 days.* Closes the Coder-vs-laptop gap.
10. **HCT-29 (new or HOL-661 alias)** — Per-executor + per-task cost surface. *S, ~1 day.*
11. **HCT-14 extend** — Browser notifications on RunFinished/RunError. *S, ~0.5 day.*

**At end of Tier 3**: HoliChat is *better* than VK for the user's daily workflow — harvest, cost, dispatch, notifications, project config are all first-class.

### Tier 4 — Low / would-be-nice / explicit defer

- HCT-17 — Inline PR review (diff + comments in chat). Defer until personal switchover stabilises.
- HCT-30 (defer-stub) — Preview server. Per user explicit de-prio.
- HCT-15/16 — Additional executor adapters. As-needed.
- HCT-22 — Decouple chat from MCP (standalone-then-orchestrate). In progress; complete on its own track.
- HCT-20 — Git-repo decoupling (any directory). Useful but not blocking switchover.

### Total Tier 1+2+3 = ~15 dev-days

Compare to the V1 public-launch MVP budget (~17–19 dev-days per `spike-strategic-next-steps-2026-05-20.md:399`). Personal switchover sits **inside** the same window: shipping HCT-3 through HCT-12 plus the 4 new HCT issues from §5 yields both public-launch readiness AND personal switchover in one sweep. No double-spend.

---

## 7. Strategic notes (opinionated)

Three judgement calls the user can override:

1. **Don't wait for holichat-mcp Phase 1 (HCT-7) to ship HCT-26's `/dispatch`.** The mailbox-based A2A protocol already works against `mcp__vibe_kanban__start_workspace`. Ship `/dispatch` against VK MCP first, swap to holichat-mcp later. Pattern: same trick the user just used to dispatch this audit session.

2. **Bump HCT-5 and HCT-6 priorities now, in this session.** Both are currently `low` / `medium`. That's wrong for the personal-switchover gate. (Decision: do this in a follow-up VK MCP call, separate from the doc PR.)

3. **The "surprise gap" with highest leverage is G4 / HCT-26 (composer `/dispatch`).** Without it, HoliChat ships as "the chat surface" — a peer to assistant-ui — and not as "the HoliCode orchestrator's cockpit." That's the differentiating wedge per `spike-vk-discord-content-synthesis.md:323-347` (SHAH + HearmemanAI + mickmister cohort). Don't ship V1 publicly without HCT-26 even if the personal-switchover use case alone wouldn't strictly demand it.

---

## 8. Cross-reference index — prior research linked, not duplicated

Per user direction 2026-05-21 ("z tym, że już były takie tematy wcześniej, więc warto tam podpiąć istniejące linki"), this audit links rather than re-investigates:

| Prior research | What it covers | Where this audit references it |
|---|---|---|
| **VIB-52** 6 functional areas | structural reference for A–F | §2 every row; §1 methodology |
| `docs/research/area-a-cli-orchestration.md` | Area A (executors, ACP, AG-UI) | §2 Area A table |
| `docs/research/area-b-agile-board.md` | Area B (tracker, workspaces) | §2 Area B table |
| `docs/research/area-c-runtime-environment.md` | Area C (worktrees, preview, scripts) | §2 Area C table; §4.G2 |
| `docs/research/area-d-session-chat.md` | Area D (chat UI alternatives + AG-UI mapping) | §2 Area D table |
| `docs/research/area-e-multi-user-platform.md` | Area E (auth, sync, RLS) | §2 Area E table |
| `docs/research/area-f-application-shell.md` | Area F (Tauri, drafts, ts-rs, MsgStore) | §2 Area F table |
| **VIB-186** OSS MVP scope + §11 8 OQs | V1/V2 cut definition | §2 notes "by design" gaps; §3 effort estimates; §5 cost; §6 budget |
| **VIB-187** VK community validation appendix | insider quote validation (#2813, #2448, #3406) | §3.M2, §4.G2 |
| **VIB-189** Cline community deep-dive | local-LLM + cost-anxiety cohort | §4.G3 |
| **VIB-190** VK Discord content synthesis | 6-area community-signal map | §2 Area A/B/C/D/E/F community-signal columns indirectly; §4.G3, §4.G4 |
| **VIB-198** Strategic next steps synthesis (2026-05-20) | resolved OQs, current launch posture | §6 budget alignment; §7 priority calls |
| **VIB-33** Session Chat UI bug-fixes epic (15 sub-issues) | VK chat technical gaps | §2 Area D — backs the claim that HoliChat's chat surface is ahead |
| **HOL-657 / 658 / 674 / 689 / 690** | strategic / preview path / community pattern / license / proxy | §7 cross-reference (HOL-661 for cost; HOL-689 not blocking personal-switchover) |
| `.github/skills/workspace-harvest/SKILL.md` | harvest as a HoliCode skill | §3.M3, §4 G1, §5 HCT-25 |
| `.github/skills/agent-session-protocol/SKILL.md` | A2A protocol v1.1 + topic projection | §3.M3, §4.G4, §6 Tier 1 step 4 |

**Cline correction (per user direction 2026-05-21)**: Cline is a company with VC backing, not an organic community project (`spike-cline-community-deep-dive.md` should be read as competitive analysis of a funded competitor, not as community-organic signal). This audit treats the Cline-community-deep-dive content as "Cline-the-company's-user-cohort" rather than "Cline-the-OSS-community." No claim in this doc relies on a "Cline is organic community" assumption.

---

## 9. A2A handoff

Dispatched from session `9192e00c-2b14-4cb6-8f97-eb424647bff7` via invocation `2026-05-21T13:00:00Z-hct23` (max_hops=1). This worker session sends a single completion callback with `intent: callback`, `status: complete`, `max_hops: 0`, summarising:

- doc path
- new HCT issues recommended
- priority bumps requested on HCT-5 / HCT-6
- Tier-1 punch list (4 issues, ~6 dev-days)
- PR URL once opened

No sub-dispatch occurred (per dispatch constraint).
