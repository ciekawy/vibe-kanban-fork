# VIB-46 TASK-5: Integration smoke — thinking visible across model + agent matrix

| Field | Value |
|---|---|
| Story / Parent | VIB-46 |
| TD | TD-001 §6 |
| Status | ready |
| Size | S (<1d) |
| Components | `crates/executors`, `packages/web-core` |
| Depends on | TASK-1, TASK-2, TASK-4 |
| Type | enhancement |
| Optional? | yes |

## Scope
End-to-end smoke verifying the three VIB-46 outcomes against a running stack.

## Deliverables
- [ ] Test matrix executed manually (or scripted) in `pnpm run dev`:
  | Model | Context | Variant | Expected |
  |---|---|---|---|
  | Opus 4.7 | default | DEFAULT | thinking visible |
  | Opus 4.7 | 1m | DEFAULT | thinking visible, gauge shows 1M |
  | Opus | 1m | DEFAULT | thinking visible (regression check) |
  | Sonnet | default | a custom-agent variant | thinking visible (root bug fix) |
  | Haiku | default | DEFAULT | no reasoning selector shown |
- [ ] Capture results in a short table inside the PR description.
- [ ] Verify upgrade path: pre-fork workspace (with `model_id: "opus[1m]"` stored) opens correctly.

## Acceptance Criteria
- [ ] All matrix rows pass.
- [ ] No new console errors / warnings in the browser DevTools that didn't exist on `main`.
- [ ] No crashes from `cargo test --workspace` or `pnpm run check`.

## Notes
- This task is optional: skip if TASK-1..4 each include their own assertions and the maintainer is comfortable shipping without an explicit smoke pass.
- If skipped, add a one-line note to the PR: "smoke covered by per-task ACs".
