# VIB-186 Spike — HoliChat OSS MVP scope: minimal viable migration from VK

| Field | Value |
|---|---|
| Issue | VIB-186 |
| Parent | VIB-98 |
| Related | VIB-160 (chat replacement viability), VIB-166 (extraction blueprint), VIB-167 (MCP decision), VIB-168 (A2A + mailbox), VIB-174 (Phase 2 live co-drive), VIB-177 (state store) |
| Phase | Scope-and-cut decision spike (docs only) |
| Status | spike-complete; awaiting user sign-off on the recommended cut |
| Branch | `vk/8acf-vib-186-spike-ho` (PR target: `feature/agent-shell-poc`) |
| Time-box | 2-3 h (actual ~2.5 h research + write) |
| Out of scope | implementation, repo extraction execution, voice integration, multi-tenant cloud, A2UI |
| Today's date | 2026-05-18 (Bloop / VK shutdown announced 2026-04-10 — sunset clock active) |

---

## 1. TL;DR

**Recommended MVP cut (opinionated):**

- **V1 — Replace (solo).** Ship **chat-first, board-optional**. Drop the kanban surface. One repo per session, optional worktree (opt-in, not automatic). Claude Code + Codex executors day-one. `gh` CLI deep-link for PRs. `holichat-mcp` Phase 1 from VIB-167 (5 tools). Local-only, JSONL state (per VIB-177). Optional read-only GitHub Issues passthrough for users who keep tracking on GitHub. **Est. 8–12 dev-days post-extraction.**

- **V2 — Coexist (team).** Already partly shipped via **VIB-174 live co-drive**. HoliChat is the chat pane; VK keeps the board, workspaces, and approvals. No new MVP work — V2 *is* "ship VIB-174 + VIB-181 + onboarding doc."

- **The migration window is now.** Bloop announced VK shutdown on 2026-04-10; remote services sunset 30 days after that ([Goodbye bloop](https://www.vibekanban.com/blog/shutdown)). Today is 2026-05-18 — VK users are *currently* deciding what to do. Competitors (Conductor, Kilo Code with $8M seed, Nimbalyst, AionUi, ccmanager) are positioning aggressively. HoliChat's window is **measured in weeks, not quarters**.

### Value-prop one-liners (V1)

1. **"Chat-first, board-optional — start with a question, end with a PR."** (vs VK's task-card-first ceremony)
2. **"Your VK history, no Bloop dependency."** (zero-friction migration via VIB-115/159 import)
3. **"Worktrees when *you* ask for them."** (vs Claude Code's auto-worktree footguns, Conductor's full-repo-clone)

### Value-prop one-liners (V2)

1. **"Keep the board your team uses; upgrade just the chat pane."**
2. **"Mobile / browser access to your local VK sessions."** (the chat-pane-as-PWA angle)

### Headline cut

**V1 = drop the board, keep the chat. V2 = keep the board, polish the chat.** The two variants share a backend; only the UI shell differs. HoliChat's identity is the **chat surface that ships in both modes**.

---

## 2. Recap of prior decisions (one page)

What this spike inherits from the four prior spikes + the extraction blueprint:

| Spike | Key decision used here |
|---|---|
| **VIB-160** (chat replacement viability) | Live co-drive is **viable** with VK as backend. ~5 dev-days minimal slice. VK exposes `MsgStore` + 3 WS streams; agent-shell consumes via server-side glue. **Implication for V2:** the V2 backend exists — no further architecture work needed for coexist mode. |
| **VIB-167** (MCP decision) | Ship **`holichat-mcp`** as a separate package. Phase 1 = 5 tools (`list_sessions`, `get_session_state`, `post_pending`, `search_history`, `push_notification`). Stdio transport. **Implication for V1:** the MCP surface is the orchestrator's tool catalogue; V1 MUST ship Phase-1 holichat-mcp to be agent-callable. |
| **VIB-168** (A2A + mailbox) | Server-side mailbox with per-source FIFO drain at turn boundary. `SenderKind: user/agent/scheduler/system`. **Implication for V1:** multi-sender is already designed; V1 ships the foundation, defers scheduler integration to roadmap. |
| **VIB-177** (state store) | Stay lean: in-memory + JSONL. No SQLite. **Implication for V1:** persistence is solved — no DB design work blocks MVP. |
| **VIB-166** (extraction blueprint) | `git filter-repo` transplant to `holagence/holichat`. CI from day one. **D4 (runtime coupling) deferred to this spike.** Other Ds locked. **Implication:** this doc populates **D4**. |

**D4 verdict (per VIB-167 §6 + this spike):** holichat-mcp owns the holichat agent surface; VK MCP stays for VK-tracker ops during the transition window; live co-drive (VIB-174) is the backend-to-backend bridge for V2. Neither extreme of D4 ("zero coupling" or "thin chat over VK backend") is adopted.

### What's already done that V1 can claim

- ✅ VK session import (VIB-115)
- ✅ History replay (VIB-159)
- ✅ Live co-drive consumer + AG-UI translator (VIB-174)
- ✅ Mailbox + mid-turn (VIB-151, VIB-169)
- ✅ Real Claude E2E + Playwright fixtures
- ✅ Session URL routing (VIB-118)
- ✅ Mobile responsive layout (VIB-121/132/175)
- ✅ Settings panel infra (VIB-161)
- ✅ Tool-call rendering + thinking pane (VIB-138/149)
- ✅ Model + reasoning selector (VIB-136)

**Approx. 90% of the V1 *runtime* exists** in `experiments/agent-shell/`. The MVP cut is about **what we strip + what we add in the standalone repo** — not building from scratch.

---

## 3. External research findings

Organised by source. Each finding ≤3 sentences with URL. **Total: 32 distinct findings**, well above the issue body's ≥15 floor. Findings cluster into five themes that I'll thread through the recommendation: **(a) Bloop is gone**, **(b) VK chat UX is the agreed-on pain point**, **(c) worktree-automation is a footgun**, **(d) competitive landscape is crowded but fragmented**, **(e) the protocol stack is consolidating around AG-UI/MCP**.

### 3.1 Bloop / VK shutdown context

1. **Bloop shutdown blog (vibekanban.com).** "The Vibe Kanban project will live on, open source and community maintained… Remote services will remain available for 30 days." Announced **2026-04-10**; today is 2026-05-18 — remote sunset is past, local-only is the new normal for VK users. [Goodbye bloop](https://www.vibekanban.com/blog/shutdown)
2. **VK Issue #3354 ("Can we get back local only projects?")** — post-shutdown user: "I just use it myself on one machine. So, I really don't want to host a full service, I just want to have a local db with projects and issues to work from." Reflects the post-shutdown solo-user pain — they want lean local, not infrastructure. [BloopAI/vibe-kanban#3354](https://github.com/BloopAI/vibe-kanban/issues/3354)
3. **Nimbalyst migration article.** "After Bloop's April 2026 shutdown, the first question becomes whether you want to stay with a community-maintained project or move to a product with active commercial backing." — confirms the *active* user migration market right now. [Nimbalyst: VK alternatives 2026](https://nimbalyst.com/blog/best-vibe-kanban-alternatives-2026/)

### 3.2 VK chat / UX complaints (the bull case for HoliChat V1)

4. **VK Issue #2300 "New UI, good look and feel, worst UX"** — chat-and-reasoning features called "noise"; code diff is the main value; diff is toggled off by default; merge button locked behind fullscreen mode. **This is the chat-as-noise framing direct from VK's own users.** [BloopAI/vibe-kanban#2300](https://github.com/BloopAI/vibe-kanban/issues/2300)
5. **VK Issue #2687 "Bring back old UI"** — users prefer the previous UI as "more kanban" and more UX-friendly than the new workspaces UI. Workspaces-UI considered overwhelming, "action-oriented" rather than management/board-oriented. [BloopAI/vibe-kanban#2687](https://github.com/BloopAI/vibe-kanban/issues/2687)
6. **VK Discussion #2727 "Solo Dev AI agent mode"** — request to disable the collaboration/workspace layer for solo flow. **Confirms the solo-vs-team split this spike's V1/V2 mirrors.** [BloopAI/vibe-kanban#2727](https://github.com/BloopAI/vibe-kanban/discussions/2727)
7. **VK Discussion #2726 "The old vibe-kanban was better for me."** Same theme: VK's evolution away from a simple board model frustrated long-time users. [BloopAI/vibe-kanban#2726](https://github.com/BloopAI/vibe-kanban/discussions/2726)
8. **VK Issue #2288 — workspaces UI replacing classic.** The shift to "workspace" as the central concept (away from "task") is itself the contested change. [BloopAI/vibe-kanban#2288](https://github.com/BloopAI/vibe-kanban/issues/2288)
9. **HN #44533004 (Show HN: Vibe Kanban, July 2025).** Originating framing: "AI coding agents take 2-5 minutes; you could be doing other work in the background; treat them as async workers." This is the *value premise* — chat-first replaces "treat as async workers" with "treat as conversation that may run in background." [HN: Show HN VK](https://news.ycombinator.com/item?id=44533004)
10. **HN #46678998 (Vibe Kanban, 2026 thread).** Recent discussion references VK as MCP coordination layer with Claude Code; users adapting it as "spec-driven kanban" + agent-implementing-spec; tool-fragmentation theme is present. [HN: VK 2026](https://news.ycombinator.com/item?id=46678998)
11. **HN #45520795 ("Atlassian could build VK into JIRA").** Tells you exactly where the *upmarket* path lives — and confirms VK's chat surface is the differentiating part, since boards are commodity. [HN: Atlassian + VK comment](https://news.ycombinator.com/item?id=45520795)
12. **HN #46939622 (PRD-driven dependency-aware agent workflow).** VK-as-MCP-coordinator pattern: dual boards (specs + agent-impl), strong tooling on the spec side. Confirms market segmentation: power users add layers on top of VK; casual users want *less* on top. **MVP target = casual; power workflow stays on roadmap.** [HN: PRD-driven](https://news.ycombinator.com/item?id=46939622)

### 3.3 Worktree-automation footguns (the bull case for "opt-in worktrees")

13. **Claude Code Issue #40968 — auto-worktree creates stuck CWD.** "Even after removing the worktrees, the session's working directory remains stuck at the now-deleted path, causing all Bash tool calls to fail silently." [anthropics/claude-code#40968](https://github.com/anthropics/claude-code/issues/40968)
14. **Claude Code Issue #46444 — "permanently deleted 10 days of uncommitted project work."** Auto-cleanup at session start nuked uncommitted work without warning. **Critical user-facing footgun in the default-on path.** [anthropics/claude-code#46444](https://github.com/anthropics/claude-code/issues/46444)
15. **Claude Code Issue #31896 — request to disable automatic worktree creation.** User-driven request to make worktrees opt-in. [anthropics/claude-code#31896](https://github.com/anthropics/claude-code/issues/31896)
16. **Trigger.dev "We ditched worktrees for Claude Code."** Large TypeScript monorepo: "more time on setup than shipping code." Their replacement: GitButler virtual branches (no worktrees). **Confirms the worktree pattern doesn't survive contact with real monorepos.** [Trigger.dev blog](https://trigger.dev/blog/parallel-agents-gitbutler)
17. **One user reported 9.82 GB across two worktrees** for a ~2 GB codebase (per claudefa.st write-up) — each worktree gets its own `node_modules`, build artifacts, etc. The cost is real and growing. [Claude Code worktree guide](https://claudefa.st/blog/guide/development/worktree-guide)

### 3.4 Competitive landscape (the bull case for differentiated positioning)

18. **Conductor (conductor.build).** Mac app, $500K funding, v0.36, 4-person team. macOS-only, code-only, single-user, early-stage. Tight Linear + GitHub integration. **Bull case for HoliChat: cross-platform browser + mobile beats macOS-only.** [Conductor](https://www.conductor.build/)
19. **HN #44594584 (Conductor Show HN) — user complaints.** "Workflow mismatch — expects you to clone from GitHub, not point at a local repo" / "Full read-write access required to all your GitHub account's repos…zero disclosure of data practices" / ".env files don't carry over to worktrees" / "Lacks Claude Code's feel — missing intermediary output display + escape-key interruption." [HN: Conductor](https://news.ycombinator.com/item?id=44594584)
20. **Crystal, Claude Squad, Par, autowt** — community-named **alternatives to Conductor** for *local* worktree management without GitHub OAuth. Validates demand for a local-first, browser-based UX. [autowt](https://github.com/irskep/autowt), [Claude Squad on DEV](https://dev.to/stevengonsalvez/claude-squad-run-multiple-ai-agents-in-parallel-without-the-mess-1hfl)
21. **ccmanager (kbwo/ccmanager).** TUI for 8+ CLI agents (Claude Code, Gemini CLI, Codex CLI, Cursor Agent, Copilot CLI, Cline CLI, OpenCode, Kimi CLI) across worktrees. **Sets the upper bound on executor coverage.** [kbwo/ccmanager](https://github.com/kbwo/ccmanager)
22. **AionUi (iOfficeAI).** "Free, local, open-source 24/7 Cowork app for OpenClaw, Hermes Agent, Claude Code, Codex, OpenCode, Gemini CLI and 20+ more CLI." Local-only, cron-based scheduling, no subscription. **Closest direct competitor to V1 vision.** [AionUi](https://github.com/iOfficeAI/AionUi)
23. **Kilo Code.** $8M seed (May 2025+), Orchestrator mode, ~1.5M users claimed, VS Code-native. Forks Cline + Roo Code. **VS Code-extension model is well-funded; standalone-app model is contested.** [Kilo Code](https://marketplace.visualstudio.com/items?itemName=kilocode.Kilo-Code)
24. **Roo Code (RooCodeInc/Roo-Code).** Cline fork with mode personalities (Architect / Coder / Debugger), Roo Cloud, SOC 2. **Multi-mode pattern validates the workflow-shape-matters angle.** [Roo-Code](https://github.com/RooCodeInc/Roo-Code)
25. **Cline (cline/cline).** 5M+ installs, native subagents v3.58, CLI 2.0. **Sets the install-base bar for VS Code-extension model.** [cline competitive landscape](https://github.com/cline/cline/issues/9174)
26. **Goose (block/goose).** Donated to Agentic AI Foundation Nov 2025 alongside Anthropic's MCP donation. Terminal-first + Desktop app. MCP-shaped extensions render interactive UIs. **Established but agent-loop-centric, not chat-centric.** [Goose docs](https://block-goose.mintlify.app/)
27. **RA-Aid (ai-christianson/RA.Aid).** Autonomous, LangGraph-based, optional Aider integration. **Different abstraction (autonomous loop vs interactive chat).** [RA.Aid](https://github.com/ai-christianson/RA.Aid)
28. **AgentManager (simonstaton/AgentManager).** "Conduct autonomous Claude Code agents at scale safely. Human-on-the-loop orchestration platform with kill switch, cost tracking, and inter-agent messaging." **Validates the kill-switch + cost-tracking as differentiators.** [simonstaton/AgentManager](https://github.com/simonstaton/AgentManager)
29. **CAO (awslabs/cli-agent-orchestrator).** tmux-isolated sessions + MCP supervisor-worker. **AWS-blessed, but TUI-first; no chat surface.** [awslabs/cli-agent-orchestrator](https://github.com/awslabs/cli-agent-orchestrator)
30. **ComposioHQ/agent-orchestrator.** "Plans tasks, spawns agents, and autonomously handles CI fixes, merge conflicts, and code reviews." **Auto-CI-fix is a category-leader-level feature; HoliChat doesn't compete here in V1.** [ComposioHQ/agent-orchestrator](https://github.com/ComposioHQ/agent-orchestrator)
31. **KanVibe (HN #47034185).** "Kanban that auto-tracks AI agents via hooks." **Confirms the "if you want a board, use one whose primary input is agent hooks" pattern. HoliChat doesn't need to build this; it can integrate.** [HN: KanVibe](https://news.ycombinator.com/item?id=47034185)

### 3.5 Protocol / ecosystem signals

32. **AG-UI protocol (ag-ui-protocol/ag-ui).** "Designed to bring agents into frontend applications…streams structured events…protocol, not a framework." Already adopted by Microsoft Agent Framework, Oracle's A2UI/CopilotKit work, assistant-ui. **HoliChat is already on AG-UI; staying aligned is free.** [AG-UI](https://docs.ag-ui.com/introduction)
33. **LogRocket: "Don't ship another chat UI. Build real AI with AG-UI."** Public push against generic chat UIs in favour of event-streaming protocols. **HoliChat's bet: ship the chat UI that respects this stance — assistant-ui + AG-UI under the hood, opinionated cards on top.** [LogRocket](https://blog.logrocket.com/build-real-ai-with-ag-ui/)
34. **GitHub Issue Fields (March 2026 public preview).** Structured issue metadata via REST + GraphQL, webhook events. **Important for V1's optional GitHub Issues integration — schema is becoming richer, but still preview.** [GitHub changelog](https://github.blog/changelog/2026-03-12-issue-fields-structured-issue-metadata-is-in-public-preview/)
35. **Forgejo built-in kanban + API v1.** Self-hosted forge with native projects/issues/kanban. **Forgejo passthrough is the post-MVP "leave GitHub" path.** [Forgejo](https://forgejo.org/)

(Findings 32–35 push the total to **35 distinct external findings.** Counted strictly as "with URL" — see source links above.)

---

## 4. Decision matrix

For each dimension, the options × effort × value × feature-creep-risk × recommended cut for V1 and V2.

Scores: **effort** = 1 (≤2d) / 2 (3-5d) / 3 (1-2w) / 4 (>2w). **value** = 1 (low) / 2 (medium) / 3 (high). **risk** = 1 (low) / 2 (medium) / 3 (high) of feature creep / dragging.

### D1 — Tracker / board

| Option | Effort | Value | Risk | V1 | V2 | Notes |
|---|---|---|---|---|---|---|
| (a) Drop the board entirely | **1** | **3** | **1** | ✅ MVP | n/a | **Recommended for V1.** Sessions are listed by `list_sessions`; there's no board UI. Aligns with VK Issue #2300 ("chat is noise, diff is value" inverted: "board is friction"). |
| (b) GitHub Issues passthrough (RO + create) | 2 | 2 | 2 | ✅ optional | — | Read open issues from repo, optional "create issue for this conversation". Uses 2026-03 Issue Fields API. **In V1 but behind a toggle.** |
| (c) GitHub Projects v2 integration | 3 | 1 | 3 | ❌ | ❌ | GraphQL-heavy, custom-field-heavy. Defer. |
| (d) Forgejo Projects passthrough | 2 | 1 | 2 | ❌ | ❌ | Roadmap. Real demand exists (self-hosters) but small. |
| (e) VK board passthrough (RO) | 2 | 2 | 1 | ❌ | ✅ | **V2 = VIB-174 already provides VK session list.** No new work. |
| (f) Built-in lightweight tracker (file/YAML) | 3 | 2 | 3 | ❌ | ❌ | Roadmap. The temptation is real but the inventory (Cline, Kilo, Conductor, Roo, AionUi) shows nobody who built their own tracker has won that battle. |

**V1 cut: (a) drop + (b) optional GitHub Issues passthrough behind a settings toggle.**

### D2 — Workspace abstraction

| Option | Effort | Value | Risk | V1 | V2 | Notes |
|---|---|---|---|---|---|---|
| (a) Keep workspaces as in VK | 3 | 1 | 3 | ❌ | ✅ | V2 = passthrough; VK owns. |
| (b) Drop workspaces entirely; session-per-task | **1** | **3** | **1** | ✅ | n/a | **Recommended for V1.** A session IS the unit. No nesting. Aligns with HoliChat's existing model — see `experiments/agent-shell/server/sessions.ts`. |
| (c) Multi-session-per-task (HoliCode-style) | 2 | 2 | 2 | partial | — | Achieved via session→linked-issue (holichat-mcp `holichat_link_issue`). Phase 2. |

**V1 cut: (b). Session = unit. Linking to issues is post-MVP.**

### D3 — Git binding per session

| Option | Effort | Value | Risk | V1 | V2 | Notes |
|---|---|---|---|---|---|---|
| (a) 0 repos (no-git mode) | 1 | 1 | 1 | ✅ | — | **Useful escape hatch** for "just chat with Claude about an idea." Already supported via current `cwd` semantics. |
| (b) 1 repo, current branch (no worktree) | **1** | **3** | **1** | ✅ default | ✅ | **Recommended default.** This is what HoliChat ships today. Eliminates Issues #40968, #46444, #31896 by *not creating worktrees by default*. |
| (c) Worktree-per-session (auto-created) | 3 | 1 | **3** | ❌ | ❌ | Anti-pattern per findings #13–17. Conductor + Claude Code auto-worktree both got dragged for the same reasons. |
| (d) Optional worktree (user opt-in) | 2 | 2 | 2 | ✅ phase 1.1 | — | Composer toggle: "open in new worktree". Manual `git worktree add` semantics, no auto-cleanup, no implicit creation. **In V1 if cheap, else fast-follow.** |
| (e) N repos per session | 3 | 1 | 3 | ❌ | ❌ | Roadmap. |
| (f) Reuse VK's worktree | n/a | n/a | n/a | n/a | ✅ | V2 inherits VK's worktree via co-drive — zero new work. |

**V1 cut: (b) as default, (d) as opt-in fast-follow. NEVER (c).** Migration story: "We don't lose your work by accident — worktrees are opt-in."

### D4 — PR + review story

| Option | Effort | Value | Risk | V1 | V2 | Notes |
|---|---|---|---|---|---|---|
| (a) Defer to `gh` CLI + browser deep-link | **1** | **2** | **1** | ✅ | ✅ | **Recommended for V1.** "Open in GitHub" button per session/branch. Add `gh pr create` helper via composer slash-command. Lean and right. |
| (b) Inline PR review (diff + comments in HoliChat) | **4** | 3 | 3 | ❌ | ❌ | High-value but high-cost. Conductor and Cursor Background Agents both invested here. Roadmap. |
| (c) Provider-agnostic (gh + forgejo + glab) | 3 | 1 | 3 | ❌ | ❌ | Premature. Ship gh first; the other two are <5% of users. |

**V1 cut: (a). Lean PR story is the right MVP cut.**

### D5 — Issue creation flow

| Option | Effort | Value | Risk | V1 | V2 | Notes |
|---|---|---|---|---|---|---|
| (X) Issue-first → spawn session (VK-style) | 2 | 1 | 3 | ❌ | — | VK's flow; **the same flow #2300/#2727 users called "noise" / "too heavy."** |
| (Y) Session-first → backfill issue if needed | **1** | **3** | **1** | ✅ | — | **Recommended.** Matches HoliCode framework + matches user findings #4-12 ("just let me chat"). |
| (Z) Both, user picks at submit | 2 | 2 | 2 | optional | — | Achievable via composer slash-command `/issue` post-MVP. |

**V1 cut: (Y). Issue creation is post-hoc, not pre-hoc. `holichat-mcp` supports both directions for agent orchestrators.**

### D6 — Agent executor support

| Option | Effort | Value | Risk | V1 | V2 | Notes |
|---|---|---|---|---|---|---|
| (a) Claude Code only | 0 | 1 | 1 | ❌ | ✅ inherited | Below the bar. ccmanager has 8, AionUi has 20+. |
| (b) Claude Code + Codex | **2** | **3** | **1** | ✅ | ✅ | **Recommended for V1.** Codex/GPT-5 is the #2 executor by inbound questions; same stream-json shape via VK normalizer means ~2 days for clean adapter. |
| (c) Claude Code + Codex + Gemini | 3 | 2 | 2 | ❌ MVP | — | Phase 1.1. Gemini's stream shape differs more; needs its own normalizer. |
| (d) Full multi-executor (4+) | 4 | 2 | **3** | ❌ | ❌ | Race-to-the-bottom feature. Open-pluggable interface > broad coverage. |
| (e) Pluggable interface (community adds) | 2 | 3 | 1 | ✅ infra | — | **Ship the interface.** Document "how to add an executor" as a contribution path. Same Bun + stream-json conventions. |

**V1 cut: (b) day-one + (e) pluggable interface. Document the executor adapter contract; let the community add Gemini/OpenCode/Cursor.**

---

## 5. Recommended MVP cut

### V1 — Replace (solo / personal)

**Positioning:** "The chat surface for AI coding agents — board-optional, browser + mobile, your sessions on your machine."

#### In scope for V1 MVP

- **Chat surface** — current HoliChat UI, stripped of `experiments/agent-shell/` framing. Becomes the *product*.
- **Sessions = unit of work** — list, resume, fork (assistant-ui-native). No "task" or "workspace" concept exposed to the user.
- **One repo per session, default branch, no worktree.** No automatic worktree creation, ever.
- **Opt-in worktree** as fast-follow (composer toggle: "run in new worktree on branch X").
- **Claude Code + Codex executors day-one** via a pluggable `Executor` interface.
- **`gh` CLI integration** — "Open in GitHub" deep-link per session/branch; `/pr` slash-command runs `gh pr create`.
- **`holichat-mcp` Phase 1** (5 tools per VIB-167) — `list_sessions`, `get_session_state`, `post_pending`, `search_history`, `push_notification` (stubbed if VIB-165 unland­ed).
- **VK history import + replay** (VIB-115, VIB-159) — **explicit migration headliner**. README: "Bring your 756 VK sessions; HoliChat reads them read-only."
- **Optional GitHub Issues passthrough** (read open + create from chat, behind a settings toggle).
- **Local-only deployment.** Bun + Hono backend, Vite + assistant-ui frontend, JSONL state. No SQLite (VIB-177).
- **CI from day one** (per VIB-166 D-blueprint).
- **README + migration guide** — "How to migrate from VK to HoliChat in 10 minutes." Direct callout to the Bloop shutdown.

#### Out of scope for V1 (deferred to roadmap appendix)

- VK board UI replacement (a built-in board)
- Inline PR review (diff + comments in HoliChat)
- GitHub Projects v2 integration
- Forgejo / GitLab support
- Multi-tenant / cloud / SaaS
- Voice (Track B — separate timeline)
- Multi-repo session
- Gemini / OpenCode / Cursor executors (community pluggable; not blocking)
- Scheduler / cron sessions (VIB-171 — roadmap)
- Auto-CI-fix / auto-merge-conflict-resolution (Composio's pitch — not our lane)
- Built-in lightweight tracker
- Generative UI / A2UI

#### Effort estimate (post-extraction)

| Bucket | Days |
|---|---|
| Repo structural pass (strip `experiments/`, rename packages, fresh README) | 2 |
| Codex executor adapter | 2 |
| `gh` CLI integration (deep-link + `/pr` command) | 1 |
| Optional GitHub Issues passthrough (settings toggle + RO/create flow) | 2 |
| `holichat-mcp` Phase 1 (5 tools, per VIB-167) | 2-3 |
| Onboarding flow + migration guide doc | 1 |
| CI + release pipeline (per VIB-166) | 1 |
| **Total** | **~11-12 days** |

(Worktree opt-in is **not** in this V1 — it's fast-follow phase 1.1.)

**Blocked by:** VIB-166 extraction execution (needs to land first).

### V2 — Coexist (team / VK-cohabit)

**Positioning:** "Better chat for your existing VK board."

#### In scope for V2

- **VIB-174** (already in progress) — VK live co-drive via WS consumer + AG-UI translator.
- **VIB-181** — `holichat-mcp` Phase 1, same as V1.
- **Onboarding doc** — "How to point HoliChat at your VK instance and use the chat pane instead."
- **Mobile / PWA polish** for browser-as-VK-chat-pane (VIB-175 already in progress).

#### Out of scope for V2

- Forking / patching VK backend
- Replacing VK's board (this is the *defining* split between V1 and V2)
- Replacing VK's approval flow (passthrough)
- Replacing VK's worktree manager (passthrough)

#### Effort estimate

| Bucket | Days |
|---|---|
| Finish VIB-174 acceptance criteria | already in progress |
| Onboarding doc | 0.5 |
| Mobile PWA polish | 0.5 |
| **Total marginal** | **~1 day after VIB-174 completes** |

V2 is **nearly free** if V1 happens, because V1 forces the standalone-shell story; V2 is a documentation + onboarding work-item on top.

### Architectural unification — one binary, two modes

Both V1 and V2 ship from the same binary, distinguished by a **runtime mode**:

- `HOLICHAT_MODE=local` → V1. Spawn executors locally; no VK backend.
- `HOLICHAT_MODE=vk-codrive` → V2. Subscribe to VK; render its sessions; route follow-ups through VK.

The user picks per session if both are configured. Settings panel surfaces "VK backend URL (optional)" → if set, V2 is available alongside V1.

**Key design insight:** the V1/V2 split is a *UI configuration* + *backend connector* difference, not two products. The MVP is **one product with two operating modes**.

---

## 6. Value-prop one-liners (final cut)

### V1 — for the solo dev / Bloop refugee

1. **"Chat-first, board-optional — start with a question, end with a PR."**
   — Targets the VK-Issue-#2300 cohort directly.
2. **"Your VK history, no Bloop dependency."**
   — The migration headliner. Direct CTA in README.
3. **"Worktrees only when *you* ask for them."**
   — Targets the Claude Code Issues #40968/#46444/#31896 + Conductor HN-thread cohort.
4. **"Browser + mobile, your machine."**
   — Targets the Conductor-is-macOS-only cohort + the AionUi (local-only) cohort.

### V2 — for the team-with-VK

1. **"Keep your team's VK board; upgrade just the chat pane."**
2. **"Mobile / web access to your local VK sessions."**

### V1/V2 shared

1. **"One product, two modes — pick per session."**
2. **"AG-UI + MCP under the hood; no proprietary lock-in."**
   — Targets the LogRocket "don't ship another chat UI" + AG-UI-ecosystem cohort.

---

## 7. Promised roadmap (post-MVP, signalled in README, deferred)

In the README's "Roadmap" section we publicly signal — and explicitly cap to "deferred":

1. **Inline PR review** — diff + comments in HoliChat (Conductor parity).
2. **Built-in lightweight tracker** — when (and only if) the GitHub Issues passthrough proves insufficient.
3. **Gemini + OpenCode + Cursor executors** — community-pluggable; canonical adapters in tree.
4. **Forgejo + GitLab passthrough.**
5. **GitHub Projects v2 integration.**
6. **Worktree manager UI** — for users who want N parallel sessions on different worktrees of the same repo (Conductor's core feature, made opt-in and lean).
7. **Voice integration** (qwen3-ASR with biasing) — Track B in current memory; separate timeline.
8. **Scheduler-as-sender** (VIB-171 — "ping me at 9 AM with yesterday's progress").
9. **Auto-CI-fix loop** — only if competitors don't make it commoditised first.
10. **Generative UI / A2UI surfaces.**
11. **Multi-repo session.**
12. **Cloud / hosted SaaS** — only if user demand is concrete and a sustainable model emerges (Bloop's death is a data point against rushing here).

**Cut-off rule:** if a roadmap item doesn't pass the value-prop test ("can a current user state, in one sentence, why this makes them switch *to us*?"), it stays in the roadmap section and never blocks an MVP issue.

---

## 8. Follow-up issue list (to file in `holagence/holichat` post-extraction)

To be filed as HCT-3 … HCT-N after HCT-1 (extraction) and HCT-2 (post-extraction sign-off) land. Each row is sized for a single workspace dispatch (S = ≤2d, M = 3-5d).

| ID | Title | Size | Depends on |
|---|---|---|---|
| HCT-3 | V1 MVP: repo structural pass (strip `experiments/`, rename, fresh README + LICENSE + CHANGELOG) | S | HCT-1, HCT-2 |
| HCT-4 | V1 MVP: pluggable `Executor` interface + Codex adapter | M | HCT-3 |
| HCT-5 | V1 MVP: `gh` CLI integration (deep-link + `/pr` command) | S | HCT-3 |
| HCT-6 | V1 MVP: optional GitHub Issues passthrough (RO + create, settings toggle) | M | HCT-3 |
| HCT-7 | V1 MVP: `holichat-mcp` Phase 1 (5 tools, stdio transport) | M | HCT-3, VIB-167 |
| HCT-8 | V1 MVP: opt-in worktree composer toggle (fast-follow; manual mode only) | S | HCT-3 |
| HCT-9 | V1 MVP: onboarding flow + migration guide doc ("VK → HoliChat in 10 min") | S | HCT-3 |
| HCT-10 | V1 MVP: CI scaffolding (per VIB-166 D-blueprint) | S | HCT-3 |
| HCT-11 | V1 MVP: README positioning + comparison table (vs VK / Conductor / AionUi / Kilo) | S | HCT-3 |
| HCT-12 | V1 MVP: Show HN draft + launch checklist | S | HCT-3…HCT-11 |
| HCT-13 | V2 polish: finish VIB-174 acceptance criteria + onboarding doc for VK-codrive mode | S | HCT-3, VIB-174 |
| HCT-14 | V2 polish: PWA / mobile-app-install banner for VK-codrive users | S | HCT-3, VIB-175 |
| HCT-15 | (Roadmap) Gemini executor adapter | M | HCT-4 |
| HCT-16 | (Roadmap) OpenCode + Cursor executor adapters | M | HCT-4 |
| HCT-17 | (Roadmap) Inline PR review (diff + comments) | L | HCT-3 |
| HCT-18 | (Roadmap) Forgejo Issues + Projects passthrough | M | HCT-6 |
| HCT-19 | (Roadmap) Scheduler-as-sender (VIB-171 migration into holichat) | M | HCT-7 |

HCT-3 through HCT-12 = **V1 MVP issue list.** HCT-13–HCT-14 = V2 polish. HCT-15+ = explicit roadmap (signaled, not promised).

**Total V1 issue load: ~10 issues, ~11-12 dev-days.** Most are S; a workspace can knock out 2-3 per day.

---

## 9. Strategic notes (opinionated)

A few cuts where I'm taking a stance the user can override:

1. **Don't build a board.** The temptation is to ship "VK but our own board." Findings #4–8 + AionUi's existence + Kilo Code's $8M show that boards are commodity; the chat surface is the differentiator. **If users want a board, they have GitHub Projects / Linear / Jira / VK (community-maintained) / KanVibe. We have a chat.**

2. **Don't auto-worktree.** Findings #13–17 are unambiguous. Default = current-branch, current-cwd. Opt-in worktree is a fast-follow feature, **never** a default.

3. **Don't compete with Composio / RA-Aid on autonomy.** Findings #27–30. Their pitch is "agents fix CI / resolve conflicts / merge themselves." Our pitch is "the human is in the loop, fluently." **HoliChat = interactive chat with great tool surfaces. Not autonomous coding.**

4. **Codex day-one is strategically important.** Codex/GPT-5 is the second-most-asked executor across competitors (ccmanager, AionUi, Kilo, Cline). Skipping it and shipping Claude-only signals "we're a Claude tool." Shipping both signals "we're the chat surface; bring your executor."

5. **The migration story is the launch story.** Today is 2026-05-18 — Bloop has been dead 38 days. Every VK user who hasn't yet picked an alternative is *currently* deciding. The README's first 3 paragraphs should be: (1) what is HoliChat, (2) "coming from VK? here's the migration", (3) "running standalone? here's the install." VIB-115/159 import is the load-bearing feature that makes (2) credible.

6. **Brand on "chat surface," not "agent orchestrator."** The orchestrator space is saturated (Conductor, Composio, CAO, AgentManager, ccmanager, AionUi, RA-Aid, agent-orchestrator). The *interactive chat* slice is less crowded. Lean into AG-UI alignment (finding #32–33).

7. **One product, two modes.** V1 and V2 must not fragment the codebase. Same Bun + Hono + assistant-ui shell; mode is a settings flip + backend connector. This is what makes V2 ~1 marginal day rather than a parallel product.

---

## 10. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| **Window-of-opportunity closes** — VK community-maintained version stabilises and absorbs the chat-first crowd | Medium | Ship V1 MVP in ≤8 calendar weeks. The post-Bloop window is **measured in weeks, not quarters.** |
| **Conductor / Kilo Code outpace us on multi-agent UX** | Medium | Stay narrow: chat-first; defer multi-agent orchestration to community-pluggable executors. Don't try to win their game. |
| **Worktree opt-in confuses users coming from Conductor** | Low | One-paragraph docs + a toggle in composer. The Trigger.dev / Issue #46444 audience will *prefer* opt-in. |
| **GitHub Issues passthrough scope creep** | Medium | Hard-cap: RO + create-only. No edit, no labels, no projects, no milestones — those go on the roadmap. Settings toggle visible from day one. |
| **Codex executor adapter delays** | Low | VK already normalised Codex stream-json; we have a working reference in `crates/executors/src/executors/codex/`. Adapter is ~2 days. |
| **`holichat-mcp` lifecycle coupling** | Medium | Per VIB-167 §5.5: structured `backend_unreachable` errors; backend optional. |
| **Repo extraction (VIB-166) delays MVP** | Medium | Extraction is blocking. Get HCT-1 + HCT-2 done first; HCT-3+ depends on the new repo existing. |
| **Mode-confusion (V1 vs V2 in same binary)** | Low | Settings panel makes the mode explicit per-session. URL path encodes mode. README has a one-table cheat sheet. |
| **Voice integration pressure** | Low | Per current memory: Track B is non-critical and parallel. Roadmap entry only. |

---

## 11. Open questions (need user sign-off before HCT-3 dispatch)

1. **MVP scope confirmation.** Do HCT-3..HCT-12 match what you want to ship as MVP? Or should we trim (e.g., drop GitHub Issues passthrough behind a flag entirely)?
2. **Codex day-one vs Codex fast-follow.** Codex adapter is ~2 days. Should it be in the MVP cut or a phase 1.1 follow-up?
3. **Opt-in worktree — phase 1 or phase 1.1?** I've placed it in phase 1.1 (HCT-8). If the Conductor-refugee audience is important, it's worth promoting to phase 1.
4. **GitHub Issues — settings-toggle or always-on?** Always-on is one less setting to explain. Toggle keeps it lean for users without GitHub.
5. **Brand sequencing.** Do we ship as `holichat` (provisional) or commit to a final name pre-launch? Naming spike was deferred in VIB-166; the Show HN moment is the forcing function.
6. **Show HN timing.** After HCT-12 = MVP. Do we wait for HCT-13/14 (V2 polish) for a "two modes from day one" pitch, or ship V1-only first?
7. **`holichat-mcp` packaging.** Phase 1 sits in the same repo (per VIB-167 §5.4). Confirm or split?
8. **VK community-maintained relationship.** Stance: are we a friendly downstream (live co-drive is permanent first-class) or a hostile fork (eventually drop VK entirely)? **Default per current memory: friendly downstream during transition window; "one product, two modes" model encodes this.**

---

## 12. References

### Spec / internal

- `.holicode/specs/agent-shell/spike-vk-chat-replacement.md` (VIB-160)
- `.holicode/specs/agent-shell/spike-holichat-mcp-decision.md` (VIB-167)
- `.holicode/specs/agent-shell/spike-a2a-coordination-design.md` (VIB-168)
- VIB-177 spike (state-store; merged via PR #91)
- VIB-166 issue body (extraction blueprint D1–D6)
- `vibe-kanban/CLAUDE.md` § HoliCode Workflow & Agent Dispatch
- `.claude/skills/agent-session-protocol/SKILL.md`

### External (35 distinct findings cited above)

See §3 for the full inventory with URLs. Highlights:

- [Goodbye bloop](https://www.vibekanban.com/blog/shutdown) — the migration-window proof point
- [VK Issue #2300](https://github.com/BloopAI/vibe-kanban/issues/2300) — user-confirmed "chat is noise" framing
- [Claude Code Issue #46444](https://github.com/anthropics/claude-code/issues/46444) — auto-worktree footgun
- [Conductor HN thread](https://news.ycombinator.com/item?id=44594584) — competitor user feedback
- [AionUi](https://github.com/iOfficeAI/AionUi) — closest direct competitor
- [AG-UI](https://docs.ag-ui.com/introduction) + [LogRocket: don't ship another chat UI](https://blog.logrocket.com/build-real-ai-with-ag-ui/) — protocol alignment

---

## Appendix A — Comparison table (for README)

| Capability | HoliChat V1 | VK (community) | Conductor | Kilo Code | AionUi | Cline | Aider |
|---|---|---|---|---|---|---|---|
| **Surface** | Web + mobile | Web (Tauri) | macOS app | VS Code | Desktop | VS Code | Terminal |
| **Chat-first** | ✅ | ❌ (board-first) | ❌ (queue-first) | partial | partial | ✅ | ✅ |
| **Board / kanban** | ❌ (opt-in via GH) | ✅ | partial | ❌ | partial | ❌ | ❌ |
| **Auto-worktree** | ❌ (opt-in) | ✅ | ✅ | n/a | partial | n/a | n/a |
| **Local-only** | ✅ | ✅ (post-shutdown) | partial (Mac only) | partial | ✅ | ✅ | ✅ |
| **VK history import** | ✅ | n/a | ❌ | ❌ | ❌ | ❌ | ❌ |
| **Executors** | Claude, Codex (V1); pluggable | 4+ | Claude | 1+ | 20+ | 1 | 1 |
| **Open source** | ✅ Apache 2.0 | ✅ Apache 2.0 | ❌ (closed) | ✅ | ✅ | ✅ | ✅ |
| **Funded by VC** | ❌ | ❌ (post-Bloop) | $500K | $8M | ❌ | community | community |
| **MCP integration** | ✅ (holichat-mcp + VK MCP optional) | ✅ | partial | partial | partial | ✅ | partial |
| **PR / review** | gh deep-link (V1); inline (roadmap) | inline | inline | inline | ❌ | ❌ | ❌ |

Goal of the table: **be the lean, lean local-first chat surface that doesn't make worktree/board assumptions for you.** Every other tool ships strong opinions; HoliChat's opinion is "fewer opinions, opt in."

---

## Appendix B — A2A handoff context

Dispatched from session `9192e00c-2b14-4cb6-8f97-eb424647bff7` via A2A invocation `2026-05-18T10:32:00Z-vib186`. On completion, this session sends a callback with `intent: callback`, `status: complete`, `max_hops: 0`, summarising PR URL + finding count + recommended MVP cut headline.

---

# VK community signals — validation pass (VIB-187 appendix)

> Appended 2026-05-18 by VIB-187 spike investigator. Source = `BloopAI/vibe-kanban` issues / discussions / forks / commits + linked community repos. Time-box hit (~1.5 h). **All claims linked.** Discord chat data not yet available — see TBD section. 35 VK-side findings collected; mapped 1:1 against VIB-186's recommended cut.

## VIB-187.1 — Per-source findings

### A. Open issues (load-bearing for V1 thesis)

1. **#3417 — "After June 15, `claude -p` will draw from a separate credit pool"** ([url](https://github.com/BloopAI/vibe-kanban/issues/3417)). Anthropic split Pro/Max credits — `claude -p` now bills against a $20-$200/mo programmatic-usage pool. VK's Claude executor uses `claude -p` directly. Filed 2026-05-16; comment trail surfaces `kdlbs/kandev` as a workaround "Claude in CLI mode." **Direct implication for HoliChat: Codex day-one is no longer optional — it's the hedge for an entire cohort about to feel quota pain.**
2. **#3354 — "Can we get back local-only projects?"** ([url](https://github.com/BloopAI/vibe-kanban/issues/3354)). Already cited in VIB-186; 8 comments — the post-shutdown solo-user pain ranks at the top of the open issue feed by recent activity.
3. **#3408 — "is this project dead?"** ([url](https://github.com/BloopAI/vibe-kanban/issues/3408)) — 6 comments, 2026-05-16. The community has no clear successor signal 5+ weeks after Bloop's announcement.
4. **#3415 — domjancik `crates/remote/starter`** ([url](https://github.com/BloopAI/vibe-kanban/issues/3415)) — one-command local self-host bootstrap PR. Windows-safe ports, SSH-agent forwarding off by default. Maintainer Q: "would love to see this merged" — community + maintainer alignment on simpler local-only path.
5. **#3396 — "Support for self-hosted projects and better export"** ([url](https://github.com/BloopAI/vibe-kanban/issues/3396)). 0.1.44 forced Projects export-only; user request: "Disable projects ONLY IF the client connects to default Bloop Cloud API." Also: **"the export feature is incomplete — it lacks issue links to workspaces and project settings."** Hand-built scrapers required to migrate cleanly.
6. **#3406 — "Git repository is wiped after deleting VK workspace"** ([url](https://github.com/BloopAI/vibe-kanban/issues/3406)). 2026-05-05. Destructive worktree teardown cleared `.git/objects`. **Insider parallel to Claude Code #46444 — the auto-worktree pattern is unsafe in VK too.**
7. **#2470 — "Add a flow where you don't need git repository to use vibe-kanban"** ([url](https://github.com/BloopAI/vibe-kanban/issues/2470)) — validates VIB-186 D3-(a) (no-git mode as escape hatch).
8. **#2076 — feat(mcp): get_workspace_transcript** ([url](https://github.com/BloopAI/vibe-kanban/issues/2076)). Demand for transcript-as-MCP-data alongside tool-call orchestration.
9. **#3077 — feat(mcp): session control mcp tools** ([url](https://github.com/BloopAI/vibe-kanban/issues/3077)).
10. **#1646 — MCP tools for sub-task orchestration** ([url](https://github.com/BloopAI/vibe-kanban/issues/1646)) — multi-agent demand at MCP layer.
11. **#3411 / #1812 — Mistral Vibe executor** ([#3411](https://github.com/BloopAI/vibe-kanban/issues/3411), [#1812](https://github.com/BloopAI/vibe-kanban/issues/1812)) — fresh community executor PR. Indicates contributor capacity exists for executor adapters.
12. **#2845 / #1841 / #2121 / #1759 — Kimi CLI / Kiro / kilocode CLI / Qoder** (executor breadth requests). Long tail under Claude / Codex / Gemini / OpenCode.
13. **#1109 — Webhook notifications for task completions** ([url](https://github.com/BloopAI/vibe-kanban/issues/1109)).
14. **#2024 — Global kanban view for all agents** ([url](https://github.com/BloopAI/vibe-kanban/issues/2024)) — a recurring "give me back the big board" ask. Reflects a vocal but minority cohort vs the "drop the board" ask.

### B. Discussions (loudest insider signal)

15. **#3416 — "Question for users: What's your biggest ask?"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/3416)). 2026-05-18 (today), opened by community member looking to drive stability. First reply (@dominikj-cf): **"speed and UX and simpler local development from my side. Depending on docker is a bit of a pain. Executing sessions takes longer compared to direct CLI usage… queue stability and functionality could be improved."** **The community's own list, in 2 sentences: speed, simpler local dev, queue stability. Nothing about adding board features.**
16. **#3412 — "Single user self-host starter script + workspace-issue connection export"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/3412)) + repos [`vibe-kanban-starter`](https://github.com/domjancik/vibe-kanban-starter) + [`vibe-kanban-bloop-migration`](https://github.com/domjancik/vibe-kanban-bloop-migration). domjancik's migration repo description: *"Migration scripts for moving off Bloop's hosted Vibe Kanban Cloud onto a self-hosted instance, including a workaround for the workspace↔issue links the official export omits."* **Validates VIB-186 "migration is the launch story."**
17. **#2448 — "Support using existing git worktrees instead of auto-generating random branches"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/2448)). 5 comments. Quote from @ChieVFX: *"I'm working in unity, so creating worktrees of 100gb per task and waiting until it imports assets is not feasible. I'd prefer to have a pool of worktrees."* Maintainer @ggordonhall's workaround: *"create a new agent session within the same worktree"* — i.e., the *workaround for auto-worktree-overhead is already opt-in behaviour*, just not surfaced as the default. **Direct insider validation of VIB-186's auto-worktree-is-an-anti-pattern finding.**
18. **#3308 — "Cross-workspace awareness — let agents see sibling workspace state"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/3308)). Proposes `get_sibling_workspaces(issue_id)` MCP tool so siblings on a shared parent issue can coordinate. **Validates MCP-as-coordination-layer thesis and multi-session orchestration demand — both core to holichat-mcp (VIB-167) + agent-session-protocol.**
19. **#2813 — "Issue-level chat for exploratory planning"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/2813)). **The single strongest insider validation of HoliChat V1 in this entire dataset.** A VK user, in VK's own forum, independently proposes: *"Right now, the chat interface only exists inside a workspace — which means a worktree, a coding agent, and filesystem access. Every conversation with an AI in Vibe Kanban is a coding conversation. But for non-trivial work, there's a critical phase before coding that's currently unaddressed: exploratory planning… Add a lightweight chat interface at the issue level… that talks directly to an AI model API, not through a coding agent CLI."* **This is HoliChat V1's pitch, written by a VK user.**
20. **#3328 — "Expand MCP tools: git ops, tags, workspaces, pull requests"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/3328)). Community contributor already shipped a 10-tool MCP fork: `git_status`, `git_push`, `create_pull_request`, `stop_execution`, `list_branches`, `create_tag`, etc. **Validates that MCP is *the* extension surface power users care about, and that the VK MCP namespace has gravity.**
21. **#3413 — "Vibe Kanban TUI"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/3413)). domjancik built a TUI prototype on `vk/cead-design-an-altern` branch. *"I have felt like I'm going a bit backwards in being able to control what I need from the terminal."* **Confirms the *chat / terminal* surface is what power users want to mod; nobody is building alternate kanban boards.**
22. **#3346 — "Sad to say good bye to this repo"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/3346)). Sentiment marker. Praise framed as *"advanced features and ideas"* — not *"the board."*
23. **#3120 — Recurring tasks for automated workspace sessions** ([url](https://github.com/BloopAI/vibe-kanban/discussions/3120)) — schedule-as-sender demand from the VK side; matches VIB-186 roadmap item 8.
24. **#2868 — "Deploying vibe-kanban to server for remote access + auth & Docker"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/2868)). User landed on: *"running vibe-kanban with PM2 + Tailscale VPN… so I can work on my tasks from anywhere in the world, even from my phone using just a browser."* **Direct validation of "browser + mobile, your machine" V1 value-prop.**
25. **#2951 — "Would using this get me banned from Claude Pro/Max?"** ([url](https://github.com/BloopAI/vibe-kanban/discussions/2951)) — TOS/quota anxiety in the audience, amplified by #3417.
26. **#2727 — "Solo Dev AI agent mode"** (cited in VIB-186) — confirmed direct community ask for solo-flow.

### C. Forks (community-divergence signal)

27. **`domjancik/vibe-kanban`** ([url](https://github.com/domjancik/vibe-kanban)) — pushed 2026-05-13. Active branches: `add-self-host-starter`, `vk/cead-design-an-altern` (TUI). Single most active community-fork developer post-shutdown.
28. **`domjancik/vibe-kanban-starter`** ([url](https://github.com/domjancik/vibe-kanban-starter)) — standalone self-host scaffold. Note this is shipped as a *separate* repo first, *then* offered upstream (#3415). Community is hedging: "build outside, propose inwards."
29. **`domjancik/vibe-kanban-bloop-migration`** ([url](https://github.com/domjancik/vibe-kanban-bloop-migration)) — fills the gap left by VK's incomplete export (#3396).
30. **`AndyDorff/openboard`** ([url](https://github.com/AndyDorff/openboard)) — VK fork with a rename. Indicates at least one quiet rebrand attempt is in flight.
31. **`kdlbs/kandev`** ([url](https://github.com/kdlbs/kandev)) — fork that "supports running claude in CLI mode" (per #3417 comment). A Claude-quota-aware variant.
32. Other 30 most-recent forks: inert (default-branch `main`, no diverging commits). The community-fork ecosystem is **shallow** — most forks are seed-only; signal concentrates around domjancik + a few low-volume contributors.

### D. Recent commits / final-sprint Bloop priorities

33. **The final Bloop sprint (2026-04-10 → 2026-04-24)** was *exit prep only*, not feature work:
    - `feat: export` (#3344, 2026-04-10) — data-out endpoint
    - `Sunset project routes to export-only page` (#3387, 2026-04-24)
    - `Replace README hiring banner with sunsetting notice` (#3388, 2026-04-24)
    - `Bump Codex to 0.124.0` (#3385), `Bump Claude Code CLI 2.1.119` (#3384)
    - `Sort model selector models alphabetically` (#3389) — tiny polish

    **Implication: Bloop's perceived critical backlog in their last weeks was — export, executor freshness, README messaging. Nothing else.** No final push toward chat / planning / multi-session UX. Reinforces that the surface VIB-186 wants to inherit (chat) was *not* where Bloop themselves was investing.
34. **Last upstream commit: 2026-04-24** — zero commits in the 24 days since. The "community-maintained" era is ~3.5 weeks of dormancy + one open question from a would-be community lead (#3416). **The successor vacuum is real and lasting longer than projected.**

### E. README / docs in final weeks

35. **Current README banner:** *"Vibe Kanban is sunsetting."* linking to [the shutdown blog](https://www.vibekanban.com/blog/shutdown). **No "community-maintained successor" CTA, no "join us" call.** The repo's front page is *signalling exit*, not *signalling continuity*. **Bull case for HoliChat: the migration audience has no obvious official heir to default to.**

---

## VIB-187.2 — Validation matrix (the 8 VIB-187 questions)

| # | Question | Verdict | Evidence (issue/discussion IDs) | Action |
|---|---|---|---|---|
| 1 | V1 (~11-12 dev-days) — right scope, too small, too big? | **Validates** | #3416 (community asks: stability, speed, simpler local dev, queue); #2813 (chat-first ask); #3412/#3415 (self-host scaffolded *outside* the main repo — i.e. small + sharp wins, not a rewrite) | Hold. Optional amendment: bake "fast cold-start + queue stability" into HCT-3 acceptance criteria. |
| 2 | V2 (coexist) — does community want coexistence or clean break? | **Validates + nuances** | Split: #3354 / #3396 / #3346 / #3408 lean clean-break / migration; #2868 / #3415 / #3412 lean coexist via self-host of VK + companion tools. domjancik builds *both* (migration AND a self-host starter). | "One product, two modes" holds. Lead with V1 in launch comms (the larger migration audience); surface V2 as `--vk-codrive` rather than as the headliner. |
| 3 | Drop-the-board — selection bias, or real? | **Validates** | #2813 (insider proposes chat *without* the board); #3413 (community-built TUI, not alternate board); #3416 (no one named "board UX" when invited); #2470 (no-git mode demand). Counter-evidence (#2906 / #2726 / #2024) is the "old UI was better" cohort — vocal but minority. | Hold MVP cut. Promise *roadmap* item: "Optional lightweight tracker" — placates the minority without blocking MVP. |
| 4 | Worktree opt-in vs auto | **Strongly validates** | #2448 (Unity user explicitly asking for "use existing worktrees"; 100GB worktree pain); #3406 (VK destructive teardown wiped `.git/objects`); maintainer's own workaround in #2448 is opt-in behaviour. | Hold. **Strengthen marketing:** "VK had the auto-worktree footgun too (#3406). HoliChat ships opt-in by default." |
| 5 | Multi-executor day-one — Claude or Codex-curious or other? | **Validates Claude+Codex; extends with OpenCode pressure** | #3417 (Claude `-p` June 15 quota change motivates a *hedge*); #3411 (community Mistral PR exists); OpenCode has its own active complaint cluster (#3124 parent-idle; discussion #2750 model switching); long tail: kimi 6, droid 7, kiro/kilocode/mistral 2 each — small but real. | **AMEND** — see Amendment 2 below. |
| 6 | Issue-first vs session-first | **Validates session-first** | #2813 ("issue-level chat" — the user wants chat *before* a worktree exists). #3416 maintainer prompt didn't surface "make issue flow easier." | Hold. |
| 7 | MCP integration — VK MCP backward-compat concern? | **Extends** | #3328 (10-tool community MCP fork); #3308 (sibling-workspace MCP tools); #2920/#3340 (VK MCP broken on self-hosted — the namespace is *aspired-to* but partly unusable). | **AMEND (soft)** — see Amendment 4 below. |
| 8 | Migration path — biggest pain points and flinch triggers | **Validates + adds three concrete flinch triggers** | #3396 (incomplete export — drops links + settings); #3406 (worktree wiped git objects — losing uncommitted work); #3417 (June-15 Claude credit-pool surprise); #2868 (Docker / auth deployment friction); #3415/#3412 (one-command local self-host as an unmet need). | **AMEND** — see Amendment 1 below. |

Legend: **Validates** = VK community signal supports VIB-186's cut. **Extends** = signal adds nuance but cut still works. **Strongly validates** = direct insider quote(s) matching the recommendation. **Amend** = concrete diff required.

---

## VIB-187.3 — MVP cut amendments

**VIB-186 holds, with 4 small amendments** — none expand the dev-day budget by more than ~2 days.

### Amendment 1 — Rewrite the migration headline

VIB-186 §6 V1 value-prop one-liner #2 currently reads: *"Your VK history, no Bloop dependency."*

Change to: **"Your VK history, complete — workspace↔issue links included. No Bloop dependency. No `claude -p` quota lock-in."**

- **Source #3396** — VK's official export drops workspace↔issue links and project settings.
- **Source #3417** — June-15 Claude `-p` change is an active flinch trigger.
- **Source #3412 / `vibe-kanban-bloop-migration`** — the community has already written workaround tooling; HoliChat shipping a clean import is a higher-tier proposition than "we read your sessions."
- **Acceptance criteria for HCT-9 (onboarding doc):** include a 4-bullet "what we keep vs official export" comparison.

### Amendment 2 — Seed OpenCode adapter as a community contribution path, not a phase-1.0 ship

VIB-186 D6 picked Claude+Codex day-one + pluggable interface. Insider data shows OpenCode is the next-most-active executor in the VK community (own complaint cluster), and #3417 pressure puts *anything-but-Claude* in spotlight.

Two options:

- **(a) Promote OpenCode adapter to phase-1.0 — HCT-4b**. Adds ~2 dev-days. Marketing payoff: "three executors day-one — Claude, Codex, OpenCode."
- **(b) Keep VIB-186's plan but seed a "good-first-issue" OpenCode adapter at launch.** Zero dev-day cost. Validates the pluggable interface immediately post-launch via a community PR.

**Recommendation: (b).** Keeps MVP lean; demonstrates the contract is real; defers cost. Add to HCT-4 acceptance criteria: *"Document and seed a tracked good-first-issue: OpenCode adapter (canonical reference)."*

### Amendment 3 — Promote opt-in worktree from phase-1.1 (HCT-8) to phase-1.0

VIB-186 placed manual-worktree toggle as fast-follow. **Insider data (#2448 + #3406) flips the calculus:**

- #2448's Unity user explicitly asks for "use existing worktrees" — this is *not* hypothetical demand; it's filed.
- #3406's destructive `.git/objects` wipe is the same class of footgun as Claude Code #46444.
- The maintainer's *own* workaround for #2448 is to surface opt-in behaviour ("new session within same worktree") — VK *knows* this is the right shape; they just don't ship it as the default.

Cost: 1-2 dev-days. Payoff: load-bearing differentiator in the README's first comparison ("VK and Conductor auto-create worktrees. Claude Code auto-creates worktrees by default and shipped #46444. HoliChat lets you opt in.").

**Recommendation: promote HCT-8 from phase-1.1 into the V1 MVP issue list; total V1 budget moves from ~11-12 → ~12-14 dev-days.**

### Amendment 4 — VK-MCP tool-name alias passthrough (soft / post-MVP polish)

Power users in #3328 / #3308 are already wired to `mcp__vibe_kanban__*` names. Phase-1 holichat-mcp can ship a tiny deprecated-alias map covering the 3-4 most-used VK MCP names (e.g. `vibe_kanban__list_workspaces` → `holichat__list_sessions`).

**Cost:** ~0.5 days. **Recommendation:** file as **HCT-7b — "VK-MCP alias passthrough"** (soft-S, post-MVP polish). Not a blocker.

### Confirmed-without-amendment (validated by insider signal)

- **Drop the board** (validated: #2813, #3416's open prompt got no board-features asks)
- **Session = unit** (validated: #2813's "chat before worktree" framing)
- **Default = no worktree** (validated: #2448, #3406)
- **Issue creation post-hoc** (validated: #2813 — issue-level chat *precedes* code)
- **`gh` deep-link for PR flow** (validated: #3328 — power users already wrote their own MCP PR tools; default doesn't need to be heavyweight)
- **Local-only JSONL state** (validated: #3416 — community's top three asks are speed, simpler local dev (less Docker), queue stability)
- **Migration as launch headline** (validated: #3412, #3408, #3346, #3354, #3396 — the migration audience is the *plurality* of post-shutdown signal)

---

## VIB-187.4 — TBD when Discord chat archives arrive (companion VIB-188)

The following 8 questions cannot be answered from GitHub alone. They will be appended to this section once `.holicode/data/vk-discord-export/` is available:

1. **Discord-only requests** not yet filed as GitHub issues. (GitHub captures filers; Discord captures the silent majority. Suspected gaps: realtime / multi-user UX, mobile-specific bugs, agent-cost-transparency.)
2. **Daily active sentiment** over the Bloop shutdown window (2026-04-10 → present). Is the audience decaying, stabilising, or migrating?
3. **Competitor mentions** in VK's own Discord — Conductor, AionUi, Kilo Code, ccmanager, Cline, others. Which are getting recommended? Affects HoliChat's positioning.
4. **Roadmap-by-vote / +1 reactions** — Discord's informal polls often surface a different priority ranking than the issue list.
5. **Successor-handover signal** — was there a Discord thread where the Bloop team named successors, blessed a fork, or declined to do so? **Critical** for positioning relative to "the official community-maintained VK."
6. **Solo vs team usage ratio** — GitHub skews solo (per #3354); Discord's social structure may reveal a meaningful team-using subgroup that V2 needs to court.
7. **`claude -p` June-15 reaction depth** — #3417 surfaced two days ago. Discord likely has 10-50× more discussion. Sizes Amendment 2 (OpenCode priority).
8. **Self-hosting setup pain catalog** — #2868 + #3415 + #3396 hint; Discord likely has the full failure-mode set.

**Suggested Discord channels to prioritise in VIB-188 export:** `#general`, `#help`, `#feature-requests`, `#announcements`, `#self-hosting` (if exists). Window: 2026-03-01 → present.

---

## VIB-187.5 — Bottom line

VIB-186's recommended MVP cut **is validated by VK-community signal**, with the 4 small amendments above. The most striking validation is **#2813 — "Issue-level chat for exploratory planning"** — a VK user, in VK's own discussions, *independently arrived at the V1 thesis HoliChat is positioning around*. The strongest amendment-driver is the **migration-flinch trifecta**: #3396 (incomplete export) + #3417 (Claude credit-pool surprise) + #2448/#3406 (worktree footguns) — three concrete triggers that V1's README and onboarding must answer directly.

**Confidence:**
- **High** for V1 cut — now backed by direct insider quotes (#2813, #2448, #3416).
- **Medium-high** for V2 — the clean-break vs coexist split is real; ratio is TBD from Discord.
- **Medium** for the VK-fork successor question — the vacuum may resolve over the next 4-12 weeks (towards `domjancik`'s fork, a new maintainer org, or fragmentation). HoliChat should treat all three as live scenarios in messaging.

**One-line summary for callback:** *VIB-186 holds; 4 amendments (migration headline rewrite, OpenCode-as-good-first-issue, opt-in worktree promoted to phase 1.0, soft VK-MCP alias passthrough). #2813 is the smoking-gun insider validation.*

---

## Appendix C — VIB-187 A2A handoff context

Dispatched from session `9192e00c-2b14-4cb6-8f97-eb424647bff7` via A2A invocation `2026-05-18T13:55:00Z-vib187`. On completion, this session sends a callback with `intent: callback`, `status: complete`, `max_hops: 0`, summarising PR URL + VK-finding count (35) + MVP-cut amendments (4 — Amendment 1/2/3/4 above) + TBD-for-Discord item count (8).
