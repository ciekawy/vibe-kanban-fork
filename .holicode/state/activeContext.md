---
mb_meta:
  projectID: "vibe-kanban-fork"
  version: "0.1.0"
  lastUpdated: "2026-05-09"
  templateVersion: "1.1"
  fileType: "activeContext"
---

# Vibe Kanban (ciekawy fork) - Active Context

## Current Focus
**agent-shell POC (VIB-98) — v0.1 implementation complete on
`feature/agent-shell-poc`.** T1–T8 (VIB-99…VIB-106) plus the docs
catch-up VIB-107 are all merged. T8 (this session) lands the expanded
README, the `docs/side-by-side.md` runbook, and the `report:loc`
script (LOC reported as a comparison metric, not a gate — TD §11).
**Awaiting user walkthrough of `experiments/agent-shell/docs/side-by-side.md`**
before approving the merge of `feature/agent-shell-poc` into `main`.

### Priority Tasks
- [VIB-98] **agent-shell v0.1 walkthrough + merge approval** —
  user runs the side-by-side runbook against VK + agent-shell and
  decides whether v0.1 is "useful enough" to merge to `main`.
- [VIB-60] Own Release Pipeline under `ciekawy` scope (npm + GitHub
  Releases; Docker out of scope).
- [VIB-61] Latest Model Support umbrella; decomposed into:
  - [VIB-46] Claude Opus 4.7 + 1M context + CoT display.
  - [VIB-62] GPT 5.5 across executors.
  - [VIB-63] OpenCode executor parity.

## Ready to Start
- **agent-shell v0.2 planning** — once the user signs off on v0.1,
  promote the TD-FOLLOWUPs (1–11) and any walkthrough findings into
  VK sub-issues under VIB-98.
- **VIB-108** (backend session-replay completeness) — low-priority
  follow-up filed during VIB-105; not blocking the v0.1 walkthrough.
- VIB-46 / VIB-60 / VIB-62 / VIB-63 remain on the queue.

## Blockers
- Open scoping questions (npm scope, Docker yes/no, OpenCode CoT scope) — see Open Questions.
  Non-blocking for spec-workflow start; orchestrator should surface to maintainer.

## Recent Changes
<!-- APPEND-ONLY — Add new entries at the top, format: [ISO_DATE ISSUE_ID] description -->
- [2026-05-09 VIB-98 / VIB-106] **agent-shell v0.1 implementation
  complete.** T1–T7 (VIB-99…VIB-105) + VIB-107 (TD/spec catch-up) +
  VIB-106 (this T8: docs + side-by-side runbook + `report:loc`) all
  merged into `feature/agent-shell-poc`. v0.1 SLOC: 4009 TS+TSX total
  across 30 files (server 1320 / web 814 / shared 72 / test 1803);
  production-only subtotal 2206. LOC posture is **comparison metric,
  not a gate** (TD §11; user direction 2026-05-09; canonicalized in
  VIB-107). Next: user walks through
  `experiments/agent-shell/docs/side-by-side.md` and decides whether
  v0.1 merges to `main`.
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
1. **User runs the v0.1 walkthrough** at
   `experiments/agent-shell/docs/side-by-side.md` (VK on default port,
   agent-shell on 5180; same `CLAUDE_BIN`, same model, same `cwd`).
   Fills the assessment grid and the LOC comparison rows.
2. If "useful enough?" → merge `feature/agent-shell-poc` into `main`;
   start v0.2 planning by promoting TD-FOLLOWUPs (1–11) and
   walkthrough findings into VK sub-issues under VIB-98.
3. If gaps surface → file follow-up sub-issues under VIB-98 and
   schedule a v0.1.x polish pass before merging to `main`.
4. Resume / spawn an orchestration session per
   `.holicode/handoff/active/2026-05-05-orchestration.md` for the
   non-VIB-98 priorities.
5. Begin spec-workflow / orchestrate-story on VIB-46 (Claude CoT/Opus 4.7).
6. Intake-triage on VIB-60 (release pipeline) to lock open questions.

## Open Questions/Decisions
<!-- APPEND-ONLY — Prefix with tracker ID -->
- [VIB-98] [2026-05-08] **APPROVED by user (`approve all`)**:
  - Thinking blocks routed via AG-UI `Custom { name: "thinking" }` in
    v0.1 (Reasoning* events deferred to v0.2 / TD-FOLLOWUP-3).
  - Per-turn `Bun.spawn(claude)` in v0.1 (long-running stream-json
    deferred to v0.2 / TD-FOLLOWUP-1).
  - ~~Hard `cloc` LOC gate at 2000~~ — **REVISED 2026-05-09**: LOC is
    a comparison metric, not a quality gate. `bun run report:loc`
    reports per-dir SLOC and always exits 0; no
    `AGENT_SHELL_LOC_OVERRIDE` escape hatch. Canonicalized via VIB-107
    + VIB-106; rationale recorded in TD §11.
  - T1 path documents `curl -fsSL https://bun.sh/install | bash` as a
    per-workspace prereq (Coder base-image change is NOT in scope for
    VIB-98; revisit later if needed).
- [VIB-98] **TD-FOLLOWUPs (1-9)** — deferred work named in
  `02-technical-design.md` §10. Each gets its own VK issue at v0.2
  planning time.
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
