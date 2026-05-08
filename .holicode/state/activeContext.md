---
mb_meta:
  projectID: "vibe-kanban-fork"
  version: "0.1.0"
  lastUpdated: "2026-05-08"
  templateVersion: "1.1"
  fileType: "activeContext"
---

# Vibe Kanban (ciekawy fork) - Active Context

## Current Focus
**agent-shell POC (VIB-98) — planning complete, awaiting implementation
dispatch authorization.** spec-workflow ran end-to-end on this branch
(`vk/3162-vib-98-spec-work`, child of `feature/agent-shell-poc`):
business → functional → technical design → implementation plan are all
checked in under `.holicode/specs/agent-shell/`. Eight sub-issues
(VIB-99…VIB-106) created under VIB-98 in the Vibe Kanban tracker, with
blocking relationships matching the dependency DAG. **Do not dispatch
implementation tasks yet** — the user reviews the spec first; orchestrator
session then dispatches T1 (VIB-99) as the first independent VK workspace
via `mcp__vibe_kanban__start_workspace_session`.

### Priority Tasks
- [VIB-98] **agent-shell POC** — planning complete; T1 (VIB-99)
  ready to dispatch as the first implementation workspace once user
  authorizes.
- [VIB-60] Own Release Pipeline under `ciekawy` scope (npm + GitHub
  Releases; Docker out of scope).
- [VIB-61] Latest Model Support umbrella; decomposed into:
  - [VIB-46] Claude Opus 4.7 + 1M context + CoT display.
  - [VIB-62] GPT 5.5 across executors.
  - [VIB-63] OpenCode executor parity.

## Ready to Start
- **VIB-99** (agent-shell T1: workspace setup) — dispatch as the next
  VK workspace once the spec review approves; subsequent tasks
  (VIB-100..VIB-106) follow the blocking DAG documented in
  `.holicode/specs/agent-shell/03-implementation-plan.md`.
- VIB-46 / VIB-60 / VIB-62 / VIB-63 remain on the queue but are not
  blocking VIB-98.

## Blockers
- Open scoping questions (npm scope, Docker yes/no, OpenCode CoT scope) — see Open Questions.
  Non-blocking for spec-workflow start; orchestrator should surface to maintainer.

## Recent Changes
<!-- APPEND-ONLY — Add new entries at the top, format: [ISO_DATE ISSUE_ID] description -->
- [2026-05-08 VIB-98] **agent-shell spec-workflow complete** in worktree
  `vk/3162-vib-98-spec-work` (child of `feature/agent-shell-poc`).
  Authored `.holicode/specs/agent-shell/{00-business-context.md,
  01-functional-spec.md, 02-technical-design.md, 03-implementation-plan.md}`
  + 3 stories under `stories/` + 8 task specs under `tasks/`. Created 8
  sub-issues VIB-99..VIB-106 with blocking relationships matching the
  dependency DAG. State files updated. No code changes outside
  `.holicode/` in this session.
- [2026-05-05 VIB-59] Created VIB-59, VIB-60, VIB-61, VIB-62, VIB-63 in VK project
  `Vibe Kanban` (id `fd38a3f1-…`). Linked VIB-61 ↔ VIB-46 (`related`). Tagged VIB-59
  `documentation`, VIB-60/VIB-61 `feature`.
- [2026-05-05 VIB-59] HoliCode `.holicode/` structure initialized in worktree
  `vk/b210-i-only-initializ`; templates/scripts copied from `/home/coder/vibe-kanban/.holicode/`,
  state files populated with project-specific context.
- [2026-05-05 VIB-51] (sibling worktree `vk/7e73-apparently-along`, already done) Reverted
  upstream UI sunset of projects/organizations (`f007d0c11`, `2d19cfe40`); patched remote
  `deploy.sh` with `--force-recreate --remove-orphans` (`b1204f0cb`). Treat VIB-51 as
  merged-pending-merge into the fork's `main`.

## Immediate Next Steps
<!-- APPEND-ONLY — Add new entries at the top -->
1. **User reviews** `.holicode/specs/agent-shell/` (TD § trade-offs and
   v0.1 scope are the most decision-heavy parts).
2. Once approved, **dispatch VIB-99 (agent-shell T1)** as a fresh VK
   workspace via `mcp__vibe_kanban__start_workspace_session`. Subsequent
   tasks dispatch in DAG order: T2 → T3 → T4 → (T5 || T6) → T7 → T8.
3. Each implementation issue: task-implement → dev-review-loop → merge
   into `feature/agent-shell-poc` (NOT into `main` until v0.1 reviewed
   and approved per VIB-98 description).
4. Resume / spawn an orchestration session per
   `.holicode/handoff/active/2026-05-05-orchestration.md` for the
   non-VIB-98 priorities.
5. Begin spec-workflow / orchestrate-story on VIB-46 (Claude CoT/Opus 4.7).
6. Intake-triage on VIB-60 (release pipeline) to lock open questions.

## Open Questions/Decisions
<!-- APPEND-ONLY — Prefix with tracker ID -->
- [VIB-98] **TD-FOLLOWUPs (1-9)** — deferred work named in
  `02-technical-design.md` §10. Long-running claude subprocess,
  setMessages/branching, AG-UI Reasoning* events, multi-session,
  token-usage gauge, multi-CLI adapter, HITL approvals, SQLite store,
  worktree spawn. Each gets its own VK issue at v0.2 planning time.
- [VIB-98] **`Custom { name: "thinking" }` vs AG-UI Reasoning* events**
  — v0.1 routes thinking through `Custom` for SLOC budget; v0.2
  promotes to formal Reasoning* events when adding multi-CLI. User may
  override during spec review.
- [VIB-98] **Per-turn spawn vs long-running claude subprocess** — v0.1
  spawns a new subprocess per turn (simpler cancel); v0.2 may revisit
  long-running mode (TD-FOLLOWUP-1). User may override.
- [VIB-98] **LOC budget pressure** — v0.1 target 500-2000 SLOC. If real
  implementation overshoots, T7 reports a soft warning and T8 either
  remediates or justifies the gap. Not a hard fail unless user wants
  it to be.
- [VIB-60] Confirm npm scope (`@ciekawy/...`?) and Docker registry/tag scheme.
- [VIB-60] Maintain a `CHANGELOG-fork.md` or rely on git/tags?
- [VIB-63] Scope of OpenCode parity: at minimum match Opus 4.7 + GPT 5.5; decide whether
  to also harmonize CoT streaming there (umbrella says yes — confirm).
- [VIB-51] Schedule the merge of `vk/7e73-apparently-along` into fork `main`
  (not blocking other work, but worth landing soon).

## Active Handoffs
### Outgoing
- 2026-05-05 → orchestration session: `.holicode/handoff/active/2026-05-05-orchestration.md`
  (entry-point for the next session; see `delegationContext.md`).

### Incoming
- (none)
