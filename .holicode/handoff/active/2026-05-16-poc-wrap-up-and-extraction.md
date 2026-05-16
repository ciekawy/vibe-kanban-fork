<!--
template_type: handoff
handoff_id: "vib-98-poc-orchestrator-to-wrap-up-session"
from_conversation: "session 2b98a461-11dc-4016-a59d-8ccfbbdfeb9f (orchestrator)"
to_conversation: "next session (PoC wrap-up + extraction)"
created: "2026-05-16T15:50:00Z"
status: "active"
priority: "high"
-->

# Handoff: VIB-98 agent-shell PoC → wrap-up → holichat extraction

Context-tight handoff from the long-running orchestrator session
(`2b98a461-11dc-4016-a59d-8ccfbbdfeb9f`, workspace `5ec9e5e8-…`,
worktree `/var/tmp/vibe-kanban/worktrees/5ec9-vib-107-agent-sh/`). This
doc captures everything the next session needs to pick up the PoC
wrap-up + holichat extraction sequence without losing fidelity.

## Where we are

**Cut-off model (locked in 2026-05-16)**:

| Track | Issue | Status | Trigger |
|---|---|---|---|
| Tutaj (vibe-kanban fork) | **VIB-182** PoC wrap-up | filed, To Do | wait for 2 in-flight to merge |
| HoliChat project | **HCT-1** initial repo setup | filed, To Do | parallel; doesn't block |
| Tutaj | post-sign-off extraction execution | NOT YET FILED | user sign-off on VIB-182 |
| HoliChat | **HCT-2** migration (transplant) | NOT YET FILED | post sign-off; uses VIB-166 D1 recipe |
| HoliChat | **VIB-181** holichat-mcp Phase 1 | filed (in VK) — moves post-extraction | HCT-2 done |

**Cap**: 4 parallel workspaces ("Tary" = 4 per user, after STT clarification). Respect it.

## In-flight workspaces (as of 2026-05-16 ~15:50Z)

| Workspace ID | Issue | Status | Notes |
|---|---|---|---|
| `93691e8c-c536-460b-8618-00b79811e4fc` | **VIB-169** mailbox substrate | Running ~3-4h | Possibly stuck; check disk/host state |
| `7d7570c6-4fa6-4b5b-92a4-b29065a0b3bf` | **VIB-175** mobile UX polish | Running ~1.5h | Both touch `style.css`; trivial union merge expected |

Both expected to produce A2A callbacks. When they do, merge their PRs (squash, into `feature/agent-shell-poc`).

## Just-merged PRs (last batch, 2026-05-16 ~15:45Z)

Tip is now `3a3c98c2e`. Recent commits:

```
3a3c98c2e docs(agent-shell): VIB-177 spike — SQLite vs lean state analysis (#91)
efae436d5 docs(agent-shell): append VIB-167 user decisions on §8 open questions (#90)
175c8dd38 feat(agent-shell): two-level fold for tool-call bursts (VIB-138) (#89)
5d5eea688 feat(agent-shell): compact chat density via settings toggle (VIB-162) (#88)
cd58dcddf feat(agent-shell): live VK co-drive — consumer + AG-UI translator + REST proxies (VIB-174) (#87)
2d42f878e fix(agent-shell): default-open ThinkingDetails for replayed thinking (VIB-164) (#86)
617003a96 docs(agent-shell): VIB-167 spike — holichat MCP vs reuse VK MCP (#85)
```

## Capability inventory of current `feature/agent-shell-poc`

The PoC functionally is **chat-surface-replacement-for-VK ready** as of
the post-VIB-174 merge. Specifically:

- ✅ Native session lifecycle (turn streaming, cancel, history, reload-restore)
- ✅ VK history replay (read-only browse 756 sessions) — VIB-137 + VIB-159
- ✅ VK live co-drive (write-through via WS+REST proxy) — VIB-174 (feature-flagged via `AGENT_SHELL_VK_LIVE_ENABLED=1` + `AGENT_SHELL_VK_API_BASE`)
- ✅ Thinking renders in replay (VIB-164: `useState(true)` initial-open fix)
- ✅ Settings panel infra (Radix Dialog adaptive) — VIB-161
- ✅ Compact density toggle (CSS vars, settings-gated) — VIB-162
- ✅ Tool-fold two-level (per-sequence + per-tool, render-time grouping) — VIB-138
- ✅ Flush assistant rendering (no bubble) — VIB-163
- ✅ Real-Claude E2E gated suite — VIB-133
- ⏳ Mailbox substrate (envelope, per-source FIFO, EnqueueAck) — VIB-169 (in-flight)
- ⏳ Mobile UX polish (sticky header/footer, scroll-to-bottom, auto-shrink composer) — VIB-175 (in-flight)

## Queue (file-and-deferred — most for new repo)

These are FILED but should NOT be dispatched in current vibe-kanban tree.
Most are holichat-product work, best landed in the new repo post-extraction.

- **VIB-170** peer-agent sender ack (blocks: VIB-169)
- **VIB-171** scheduler-as-sender (blocks: VIB-169)
- **VIB-172** mailbox UI (blocks: VIB-169)
- **VIB-173** mid-turn interrupt hook (blocks: VIB-169; long-running spawn refactor)
- **VIB-176** TD-FOLLOWUP-2 edit-and-rerun + branching
- **VIB-178** TD-FOLLOWUP-9 worktree spawn
- **VIB-179** TD-FOLLOWUP-10 tool-call detail pane (natural pair with VIB-138)
- **VIB-180** BACKLOG meta (TD-FOLLOWUP-3/5/11 + T6 attachments/paste-image)
- **VIB-181** [holichat] Phase 1 holichat-mcp implementation (depends VIB-169 + best post-VIB-166)
- **VIB-165** web push notifications (settings-gated)

## Decision artifacts (where things are documented)

| Decision | Doc |
|---|---|
| Chat-surface viability + 5-day minimal slice | `.holicode/specs/agent-shell/spike-vk-chat-replacement.md` (VIB-160, PR #83) |
| A2A coordination + mailbox design (19 systems surveyed) | `.holicode/specs/agent-shell/spike-a2a-coordination-design.md` (VIB-168, PR #84) |
| MCP own vs reuse VK MCP + 8 open questions + user decisions Appendix B | `.holicode/specs/agent-shell/spike-holichat-mcp-decision.md` (VIB-167 + PR #90 appendix) |
| State store (SQLite vs lean) | `.holicode/specs/agent-shell/spike-state-store-analysis.md` (VIB-177, PR #91) — verdict: stay lean |
| Repo extraction blueprint (decisions D1-D6) | VIB-166 issue body (not a doc file, lives in tracker) |

## Outstanding A2A callbacks expected

- VIB-169 (mailbox substrate) — from workspace `93691e8c-…`, session id TBD
- VIB-175 (mobile UX polish) — from workspace `7d7570c6-…`, session id TBD

When callback arrives: `intent: callback`, `in_response_to: <dispatch invocation_id>`, `status: complete | partial | error`, `max_hops: 0`. Handle locally (no A2A reply needed).

## A2A protocol (essential)

This orchestrator's session id: `2b98a461-11dc-4016-a59d-8ccfbbdfeb9f`. ALL workers dispatched have `callback_session_id: 2b98a461-…` set. Sub-dispatch pitfall well-documented in worker prompts (workers told to use THEIR OWN session id, not parent's, for sub-dispatches like dev-review-loop).

Spec: `.claude/skills/agent-session-protocol/SKILL.md`.

## Holichat extraction sequence (post sign-off)

1. **STEP 1 (HCT-1)**: create private `ciekawy/holichat` GH repo + scaffold `.github/workflows/`, README, LICENSE TBD, .gitignore. CI green from day one (per VIB-166 user direction).
2. **STEP 2 (HCT-2, post sign-off)**: `git filter-repo --path experiments/agent-shell/ --path .holicode/specs/agent-shell/ --path-rename experiments/agent-shell/: --path-rename .holicode/specs/agent-shell/:.holicode/specs/` — transplant agent-shell history into holichat repo. Per VIB-166 D1.
3. **STEP 3 (HCT-3+)**: VIB-170/171/172/173, VIB-176/178/179/180, VIB-181 land in new repo as holichat-v0.2 work.

## What the next session should do

1. **Read this file first.** Then:
2. **Watch for VIB-169 + VIB-175 callbacks.** When they arrive: verify PRs, squash-merge.
3. **Dispatch HCT-1** if not yet running (instructions below).
4. **User opens dogfooding window** when all wave items merged → user dogfoods → files child issues under VIB-182 for any gaps.
5. **For each child bug filed**: orchestrator triages priority, dispatches small fix workers under cap=4.
6. **User signs off** on VIB-182 (explicit close + comment OR verbal in chat).
7. **File HCT-2** migration execution issue.
8. **Dispatch HCT-2** to do the transplant.

## HCT-1 dispatch instructions

HCT-1 lives in the Holichat project (`org: 97932257-efb1-450d-9160-caa43f958dbf`, `project: 8587dc79-013e-4b53-9ccb-bbd8ffa65dad`, `issue_id: f4da4e62-b321-4906-8127-4d9643ca5256`). The challenge: holichat project has NO repo yet (the issue IS about creating one).

Approach: dispatch a workspace against `vibe-kanban` repo (any branch, e.g. `feature/agent-shell-poc`), DO NOT pass `issue_id` (cross-project link may glitch), include HCT-1 details in the prompt body. Worker uses `gh repo create ciekawy/holichat --private` from the worktree filesystem, scaffolds in a `~/holichat-init/` temp dir, pushes initial commit.

A dispatch prompt skeleton is in `.holicode/handoff/active/2026-05-16-hct-1-dispatch-template.md` (if I had time to write it — otherwise reconstruct from this handoff + HCT-1 issue body).

## Disk health

As of 2026-05-16 15:50Z: `/home/coder` at 95% (8.3G free). Recovered ~2GB by removing 3 merged worktrees (`038e-vib-138-tool-cal`, `9f4a-vib-162-compact`, `afcb-vib-177-sqlite-v`). VK API was down briefly due to disk pressure; recovered post-cleanup.

User is handling broader disk cleanup themselves. If pressure returns:
- Check `du -sh /var/tmp/vibe-kanban/worktrees/*/vibe-kanban/{node_modules,target}` for hogs.
- For each completed/merged workspace: `git worktree remove --force <path>` (from `/home/coder/vibe-kanban`) + `rm -rf` the parent dir.
- Don't delete VIB-169 (`9369-vib-169-holichat`) or VIB-175 (`7d75-vib-175-mobile-u`) workspaces while their workers are still active.

## Open questions for next session

1. User asked "should wrap-up be a new session in same workspace OR a new issue?" — my recommendation: **VIB-182 issue is the proper tracker; for orchestration**, either continue in this workspace's chat or open a fresh session here. Same workspace makes sense (continuity of file paths, branch state, .holicode/ context). A new VK workspace would mean re-syncing all state. Keep it here.

2. GitHub owner for `holichat` repo — assumed `ciekawy/holichat` per user's existing GH presence at `github.com/ciekawy/vibe-kanban`. Worker should ask in its chat if ambiguous.

3. LICENSE choice for holichat — deferred per HCT-1. User to specify when comfortable (MIT? proprietary?).

## State files (cross-link)

- `.holicode/state/activeContext.md` — last updated 2026-05-09 (pre-wave); needs refresh per agent-shell v0.2 status. NOT a blocker for handoff.
- `.holicode/state/systemPatterns.md` — HoliCode dispatch protocol canonical here. Read at session start.
- `.holicode/specs/agent-shell/02-technical-design.md` — last amended via VIB-107 (PR #40); current as authority for v0.1.

## Final note

This orchestrator session has been productive over ~6 hours: dispatched 14 workspaces, merged 15+ PRs, filed 20+ issues spanning T1-T8 follow-ups, VK history replay, VK live co-drive, A2A mailbox design, settings infra, mobile UX, density, tool-fold, MCP decision spike, state store spike, holichat extraction planning, PoC wrap-up gate, and HoliChat repo init. Context is now tight enough that further coordination work risks decoherence — explicit handoff to a fresh session is the right move.

Hand-off complete. Next session: read this, take it from here.
