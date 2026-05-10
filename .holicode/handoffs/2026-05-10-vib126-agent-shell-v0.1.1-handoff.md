# VIB-126 — agent-shell v0.1.1 manual-testing arc — handoff

**Date:** 2026-05-10
**Branch:** `feature/agent-shell-poc` (NOT to be merged into `main` — research branch, slated for extraction to a new project)
**Worktree:** `72bb-vib-126-v0-1-1-m`
**Source conversation:** Vibe Kanban session `d77d3210-33e4-45fa-a1f2-ec27bd9105a0` (workspace `72bbba06-bae5-4e16-a670-9e591ea86950`). For any nuance not captured below, reach out to that session's transcript — it covers the full debug + dispatch arc end-to-end including agent-to-agent (A2A) callbacks.

## What this session was

Started as the manual-testing host for VIB-126 (agent-shell v0.1.1 walkthrough). Job was: stand up the dev server, collect user feedback against the VIB-117..125 polish PRs, and route findings back to the orchestrator (`aedae23a-8b6f-493b-978f-90421f74ed92`).

Evolved into the dispatch + integration hub for two waves of follow-up work:
1. **Wave 1 — critical/high regression fixes** (VIB-127..133) — already merged when this session resumed, just verified.
2. **Wave 2 — medium feature extensions** (VIB-134..137) — dispatched as four parallel CLAUDE_CODE workspaces with peer review (CODEX) and Playwright self-test, then merged here.

## Current branch state — `feature/agent-shell-poc`

Tip after this session's work:
```
a97cdc74a feat(agent-shell): VK session-dir import in /api/sessions (VIB-137) (#65)
b761155b3 fix(agent-shell): session picker always loads most-recent session (VIB-135 follow-up)
2ddef30bd feat(agent-shell): banner model + effort selectors (VIB-136) (#64)
a28c30b46 feat(agent-shell): session history picker UI (VIB-135) (#66)
4f5376b00 feat(agent-shell): log claude spawn argv + pin CLAUDE_EFFORT passthrough (VIB-134) (#63)
63ba4b297 feat(agent-shell): full session history replay on reconnect (VIB-129) (#61)
66e17d1f0 fix(agent-shell): restore cwd banner visibility on new sessions (VIB-131) (#60)
580e9129b fix(agent-shell): activity indicator visible on every turn (VIB-130) (#62)
72cf7a1fa feat(agent-shell): mobile viewport polish — 100dvh + pinch-zoom lock (VIB-132) (#59)
5dc17ef1c test(agent-shell): real-Claude E2E suite gated by AGENT_SHELL_E2E_REAL_CLAUDE=1 (VIB-133) (#58)
e86157315 fix(agent-shell): claude session-lifecycle fix on resume (VIB-128) (#57)
032d33bf6 fix(agent-shell): set Bun.serve idleTimeout for SSE streams >10s (VIB-127) (#56)
```

## Wave-1 verification (VIB-127..133) — all PASS by manual test

| Issue | Fix | User verdict |
|-------|-----|--------------|
| VIB-127 | Bun SSE `idleTimeout` raised so streams >10s no longer cut off | ✓ |
| VIB-128 | Claude session-lifecycle fix on resume (no more "Session ID already in use") | ✓ |
| VIB-129 | Full session history replay on reload (extends VIB-108 minimal-replay) | ✓ |
| VIB-130 | Activity indicator visible on every turn (was first-turn-only) | ✓ |
| VIB-131 | cwd banner visibility restored | ✓ |
| VIB-132 | Mobile: `100dvh` + pinch-zoom lock | ✓ |
| VIB-133 | Real-Claude E2E gated by `AGENT_SHELL_E2E_REAL_CLAUDE=1` | (test infra; not user-tested) |

## Wave-2 dispatch (VIB-134..137) — process notes

All four were dispatched via `mcp__vibe_kanban__start_workspace` with explicit instructions to:
1. Run Playwright self-tests (`AGENT_SHELL_E2E_PORT_OFFSET=500 bun run test:e2e`) before opening PR.
2. Run a peer-review loop (`hol-dev-review-loop` skill) — second agent (CODEX) reviews, implementer validates AGREE/DISAGREE/PARTIAL, fixes, loops to sign-off.
3. A2A callback to this session when PR is ready, with PR URL + Playwright pass + reviewer sign-off summary.

This is the canonical HoliCode dispatch pattern (see repo `vibe-kanban/CLAUDE.md` § HoliCode Workflow & Agent Dispatch). All four PRs went through the loop. CODEX session disconnect on VIB-137 round-2 was a known infra blip; round-1 fixes had already addressed both findings, so PR was merged.

## Wave-2 verification — partial

| Issue | PR | Reviewer | Playwright | User test |
|-------|-----|----------|------------|-----------|
| VIB-134 — log spawn argv + pin `CLAUDE_EFFORT` passthrough | #63 | CODEX, 2 rounds, signed off | 27/27 + 117 unit | ✓ user confirmed; spawn log visible: `claude ... --model X --effort Y --resume Z` |
| VIB-135 — session history picker UI | #66 | CODEX, 3 rounds, signed off | 29/29 (incl. 2 new specs) | ✓ picker visible BUT initial bug: any non-current session 404'd → restored most recent. **Fixed in commit `b761155b3`** (next entry). |
| VIB-135 follow-up — picker now restores any session | n/a (direct commit) | n/a (small fix, type-check only) | n/a (manual verify) | ✓ user confirmed working |
| VIB-136 — model + effort selectors | #64 | CODEX, 2 rounds, signed off (R1 MAJOR fixed: state was hardcoded UI defaults silently overriding env; now `string \| undefined`, omits body field when no explicit choice) | 27/27 + 130 unit | ✓ user confirmed |
| VIB-137 — VK session-dir import | #65 | CODEX, R1 signed off; R2 cut off by MCP disconnect | 27/27 serially (parallel pre-existing flakes) | NOT yet manually tested |

## The b761155b3 fix in detail (session picker bug)

Symptom (reported by user): "picker is available but regardless of selection, always just most recent session is reloaded."

Root cause: `server/sessions.ts:get(id)` only returns the in-memory `current` session. `GET /api/sessions/:id` and `/api/sessions/:id/events` both used it as the sole lookup, so any released/old session 404'd. The frontend hook (`useAgentShellRuntime`) on 404 cleared the URL and fell through to the create flow, which adopted the active in-memory session = most recent.

Fix:
- `GET /api/sessions/:id` — falls through to `summarizeSessionFile(diskPath, id)` if not in memory; returns 200 with `status: 'released'`.
- `GET /api/sessions/:id/events` — for non-current sessions, opens an SSE channel, replays historical AG-UI events from JSONL via `readHistoricalAguiEvents`, then sends a synthetic `RunStarted`+`RunFinished` so the reducer lands in a stable ready state, then closes.
- Type-check passes; manually verified by the user.

Note: this fix predates VIB-137 import logic. After VIB-137 merged, both fixes coexist in `routes.ts` — the imports include `isVkSessionId, listVkSessions` from `./vk-sessions.ts`, and the GET /api/sessions list handler dedupes native vs VK. The session-picker fix lives in the GET /:id and /:id/events handlers, which still need to know about VK session IDs (see follow-up below).

## Open follow-ups identified during this session

These are NOT yet filed as issues. The next session should triage and file as warranted.

### High signal

1. **`b761155b3` doesn't recognise VK session IDs.**
   The fix only checks `env.sessionDir` (native sessions). If the user clicks a VK row in the picker (after VIB-137), `GET /api/sessions/:id` will look in `env.sessionDir` (miss), and 404. Need to extend the fallthrough: try `summarizeSessionFile(env.sessionDir, id)` first, then `listVkSessions(env.vkSessionDir)` lookup if `isVkSessionId(id)` or by scanning. Same for the `/events` route — it should use VK's JSONL replay path.
   *Recommendation: file as a small fix issue, dispatch a workspace.*

2. **Thinking tokens still don't seem to fire on most prompts despite VIB-134.**
   VIB-134 confirmed `--effort high` is now actually passed (visible in spawn log), so the env-passthrough is correct. Recent JSONL grep still shows `had_thinking: false` on completed turns. This is now a CLAUDE-MODEL-BEHAVIOR question, not a server-arg-passthrough question. Either Claude is choosing not to think for the prompts tried, or there's a different flag interaction (e.g. `--print` mode + `--effort` may behave differently than interactive). Worth a focused investigation: pick a prompt that reliably triggers thinking in the standalone `claude` CLI, run it through agent-shell with verbose logging, compare.
   *Recommendation: file a small spike. Could be 30 minutes if the standalone CLI test reveals the flag combo, hours if it's a deeper agent-SDK quirk.*

3. **Parallel Playwright test flakes.**
   Multiple Wave-2 sessions reported parallel-execution flakes against `basic-turn` / `activity-indicator` / `cancel` specs — only happen under load. Serial run (`--workers=1`) is consistently green. This is a test-suite concurrency issue, not a code issue, but it adds friction.
   *Recommendation: low priority unless CI green-rate becomes a blocker.*

### Lower signal but called out

4. **No UI consuming the VK source tag from VIB-137.**
   The list endpoint now returns `source: 'vk'` rows, but the `SessionPicker` component does not render a "VK" badge (out-of-scope for VIB-137 because VIB-135 was still in flight when VIB-137 was scoped). Cosmetic but worthwhile so the user can tell sources apart.
   *Recommendation: small UI follow-up, possibly bundled with #1 above.*

5. **`AGENT_SHELL_E2E_PORT_OFFSET` is misleadingly named.**
   It only shifts Playwright dev ports, not `bun run dev` ports. Burned this session at the start (had to switch to `AGENT_SHELL_FRONTEND_PORT` / `AGENT_SHELL_BACKEND_PORT` instead). Either rename, or also wire it into `vite.config.ts` and `server/env.ts`.
   *Recommendation: low priority DX nit; documented in `experiments/agent-shell/CLAUDE.md` § Multi-worktree port hijacking.*

## Operational state (this worktree, right now)

- **Dev server is RUNNING** on canonical ports `:5180/:5181` with all 5 fixes pulled.
  - Frontend: `https://5180--main--myfirst--ciekawy.coder.holagence.com/`
  - Backend health: `http://localhost:5181/api/health`
  - PID + log: `/tmp/agent-shell-vib126-dev.log`
- **Session JSONL dir:** `/tmp/agent-shell-sessions/`
- **Branch:** `vk/72bb-vib-126-v0-1-1-m`, ff'd to `origin/feature/agent-shell-poc`.
- **No uncommitted changes** at handoff time (b761155b3 is committed + pushed to feature branch).

## VIB-126 disposition

The original VIB-126 brief was "manually test v0.1.1 and report verdict." That arc is now COMPLETE:
- Initial polish PRs (VIB-117..125) were tested → critical bugs surfaced (B1 SSE, B2 session-id, B3 history-replay, B4 indicator, B5 cwd banner).
- Critical/high fixes (VIB-127..133) shipped + verified.
- Medium feature extensions (VIB-134..137) shipped + 3/4 verified by user; VIB-137 is code-merged but not user-tested.

The orchestrator already marked VIB-127..133 as Done. VIB-134..137 issues should now be moved to Done by whoever picks this up — they're all merged. (Status check the next session should run: `mcp__vibe_kanban__list_issues` for each, then `update_issue` if still "In progress".)

## Recommended next steps

In priority order:

1. **Manual-test VIB-137 end-to-end** — set `AGENT_SHELL_VK_SESSION_DIR=<path-to-vk-sessions>` (find an actual VK install dir on the Coder host first; this is the unknown), restart dev server, verify VK rows appear in the picker. Confirm read-only behaviour (no POST messages succeed against VK ids). This is the only Wave-2 acceptance gate not yet satisfied.

2. **Close out the VIB-13x issue board** — flip VIB-134/135/136/137 to Done (they're merged but still "In progress" per last check before this session ended). Verify the parent epic (`0354124b-bf60-4466-941f-78f1ee450b5b`) reflects the new state.

3. **Triage the open follow-ups** — read this file's "Open follow-ups" section, decide which deserve issues (likely #1 and #2; #3-#5 are nice-to-haves). File as small issues, dispatch as workspaces if/when prioritized.

4. **Decide the extraction timeline** — the user's stated intent is to extract `experiments/agent-shell/` to a new project near term. Now is a natural break: feature branch is at a stable-ish v0.1.2-equivalent state, all critical bugs gone, the only major missing pieces are #1 (VK ID handling in restore) and #2 (thinking tokens). Whoever picks this up should ask the user whether to:
   - **(a) Keep iterating on `feature/agent-shell-poc`** — fix #1, file/decide on #2, test VIB-137, then extract.
   - **(b) Extract now** — accept the known caveats, scope #1/#2 as cleanup in the new project's first sprint.

5. **Do NOT merge `feature/agent-shell-poc` → `main`** — the user has been explicit about this twice in the source conversation. The branch is research; merging into main is not a goal.

## Pointers for the next session

- Source conversation has the full debug arc, A2A callbacks, dispatch prompts, and the back-and-forth on each fix. If anything in this handoff is ambiguous, that's the place to look.
- The repo's `vibe-kanban/CLAUDE.md` and `experiments/agent-shell/CLAUDE.md` are both required reading; they encode dispatch protocol + multi-worktree port-hijack mitigation that came up in this session.
- HoliCode skills used here: `workspace-orchestrate` (start_workspace), `dev-review-loop` (peer review), `agent-session-protocol` (A2A callbacks). The `task-init` skill is the right entry point for the next session.
