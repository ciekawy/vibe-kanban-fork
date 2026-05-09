# T8 — Docs + side-by-side runbook + cloc reporting

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §2, §11 |
| Story | STORY-03 (Scenarios 4-6) |
| Type | docs |
| Size | XS (≤ 1 day) |
| Status | active |
| Components | `experiments/agent-shell/{README.md,docs/side-by-side.md}` |

## Description

Final-task documentation: an expanded `README.md` covering install / dev /
test workflow, and a `docs/side-by-side.md` runbook describing how to run
agent-shell and Vibe Kanban back-to-back on the same Claude Code session.
Records `cloc` figures for the side-by-side LOC comparison (no hard
gate — see Implementation Step 3).

## Files to Create

```
experiments/agent-shell/docs/
└── side-by-side.md
```

## Files to Modify

- `experiments/agent-shell/README.md` — expand from the T1 scaffold to
  cover: prereqs (Bun + claude CLI), install, dev, test, fixture
  regeneration, layout overview, env-var reference, link to `docs/side-by-side.md`,
  link to `.holicode/specs/agent-shell/`.

## Implementation Steps

1. README expansion (≤ 200 lines):
   - **Prerequisites**: Bun ≥ 1.1.0 + Node ≥ 20 + `claude` CLI ≥ 2.x.
     Install commands.
   - **Install**: `bun install`.
   - **Dev**: `bun run dev`; default ports 5180 (frontend) / 5181 (backend).
   - **Env vars**: table of `BACKEND_PORT`, `FRONTEND_PORT`, `CLAUDE_BIN`,
     `CLAUDE_MODEL`, `AGENT_SHELL_SESSION_DIR`, `AGENT_SHELL_MOCK_FIXTURE`.
   - **Test**: `bun run test:e2e`. Fixture regeneration command.
   - **Layout**: a one-paragraph map of `server/`, `web/`, `shared/`, `test/`,
     `docs/`.
   - **Side-by-side comparison**: link to `docs/side-by-side.md`.
   - **Spec source-of-truth**: link to `.holicode/specs/agent-shell/`.
2. `docs/side-by-side.md`:
   - Goal: prove agent-shell can serve the same Claude Code session that
     VK can, on the same prompts.
   - Prerequisites: VK running locally on default port 5173; agent-shell
     running on 5180; both pointed at the same `CLAUDE_BIN` and same
     `cwd`; same model.
   - Steps:
     1. Start both shells.
     2. Pick a representative prompt: e.g., "summarize the README.md in
        this repo".
     3. Send the prompt in VK; observe the response. Note streaming
        smoothness, thinking-block display, and any tool-call cards.
     4. Send the **same** prompt in agent-shell; observe the response.
        Make subjective parity notes per the assessment grid (below).
   - Assessment grid (table to fill in by the user):
     | Criterion | VK | agent-shell | Notes |
     | streaming smoothness | | | |
     | thinking display | | | |
     | tool-card legibility | | | |
     | cancel responsiveness | | | |
     | dev-loop edit-to-reload | | | |
     | overall: "useful enough?" | | | |
3. `cloc` reporting (no hard gate — VIB-107 H, TD §11):
   - Add a `scripts/loc-report.ts` (or use an existing script) that runs
     `cloc` over `experiments/agent-shell/` (excluding `node_modules/`,
     `.sessions/`, fixtures, and lockfiles) and prints the
     TypeScript + TSX SLOC count to stdout. Always exits 0.
   - Add to the README a line: "Run `bun run report:loc` to print the
     v0.1 LOC figure for the side-by-side comparison."
   - Wire `bun run report:loc` into `package.json`.
   - In `docs/side-by-side.md`, add a row to the assessment grid for
     "implementation size (cloc TS+TSX)" with the agent-shell figure
     pre-populated and the VK figure left for the user to fill.
   - **Posture (user-stated 2026-05-09)**: the 500–2000 figure from TD
     §2 is a comparison baseline, not a hard gate. Don't introduce
     `AGENT_SHELL_LOC_OVERRIDE` or any failure mode tied to it. If the
     figure overshoots, surface it candidly in the runbook so the user
     can decide whether the cost is justified by the feature/quality
     gain.
4. State sync (parallel to the T8 commit):
   - Update `.holicode/state/activeContext.md` § "Recent Changes" with a
     note about agent-shell v0.1 completion.
   - Update `.holicode/state/progress.md` § "Completed Milestones" with
     the v0.1 milestone (if the user authorizes — at this T8 point the
     v0.1 implementation tasks T1-T7 should already have been merged via
     dev-review-loop).

## Acceptance Criteria

- [ ] README is self-sufficient: a developer with no prior context can
      install, run, and test the shell within 10 minutes.
- [ ] `docs/side-by-side.md` is fillable: the user can run through it and
      capture parity notes.
- [ ] `bun run report:loc` prints a TypeScript+TSX SLOC count and
      always exits 0. The figure also appears in `docs/side-by-side.md`'s
      assessment grid for comparison vs. VK. (No build failure on
      overshoot — VIB-107 H.)
- [ ] All links in README and `side-by-side.md` resolve.
- [ ] State files updated per step 4 (only if user authorizes the
      implementation phase has actually completed).

## Validation Commands

```bash
cd experiments/agent-shell
# Render README locally (or just read it)
bun run check
bun run report:loc           # prints LOC figure (no gate)
# Walk through docs/side-by-side.md with VK + agent-shell running;
# fill the assessment grid manually.
```

## Notes

- T8 closes the v0.1 epic. Once T8 lands (LOC figure recorded in the
  side-by-side runbook regardless of value), the user reviews
  `feature/agent-shell-poc` for approval to merge to `main` (per VIB-98
  description).
- The runbook should be candid: if a parity gap is real (e.g., VK
  renders diffs and agent-shell doesn't), call it out as expected v0.1
  scope per the TD-FOLLOWUP list.

## Out of Scope (post-v0.1)

- Any code changes; T8 is docs-only (plus the `loc-budget.ts` script).
- v0.2 follow-up issue creation — that's a separate planning pass once
  the user has run the comparison.
