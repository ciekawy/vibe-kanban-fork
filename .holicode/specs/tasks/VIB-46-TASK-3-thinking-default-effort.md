# VIB-46 TASK-3: Verify thinking renders for all profiles (no frontend gating to remove)

| Field | Value |
|---|---|
| Story / Parent | VIB-46 |
| TD | TD-001 §4 |
| Status | ready |
| Size | XS (<2h) |
| Components | `packages/web-core` (verification only), `crates/executors` (assertion) |
| Type | bug |

## Scope
This task is mostly verification. TD-001 §4.1 establishes that the frontend does **not** gate thinking entries — the `case 'thinking'` arm in `DisplayConversationEntry.tsx` already renders unconditionally. The actual fix is the executor-side default-effort change, already covered in TASK-1.

This task locks that decision in via tests + a brief code search to confirm no hidden gate slipped in.

## Files (read / verify)
- `packages/web-core/src/features/workspace-chat/ui/DisplayConversationEntry.tsx` (lines ~370-390)
- `packages/web-core/src/shared/lib/aggregateEntries.ts`
- `packages/web-core/src/features/workspace-chat/model/conversation-row-model.ts`

## Deliverables
- [ ] Code-search the web-core package for any conditional that could drop `entry_type.type === 'thinking'` (e.g. `filter`, `if (... thinking ...)`, capability-gated rendering). If none is found, document the result in the PR description. If one is found, remove it and add a regression test.
- [ ] Add a Vitest test that confirms `aggregateConsecutiveEntries` always preserves a single thinking entry in the **current** turn (not collapsed to the previous-turn group). One already-implicit invariant — make it explicit.
- [ ] Add an integration smoke check (manual or via the `qa_mock` executor): with `effort = None` going into `apply_overrides` and a custom-agent variant configured, the resulting CLI command contains `--effort high` and the executor emits at least one `NormalizedEntryType::Thinking` against the mocked stream.

## Acceptance Criteria
- [ ] `pnpm run check` passes.
- [ ] No conditional gating of `'thinking'` exists in `packages/web-core` or `packages/ui`.
- [ ] Manual verification: starting a workspace using a custom agent profile produces visible thinking entries in the chat view.

## Notes
- If the manual verification fails despite the executor change, the regression is upstream of rendering — file a follow-up bug rather than papering over with frontend filters.
