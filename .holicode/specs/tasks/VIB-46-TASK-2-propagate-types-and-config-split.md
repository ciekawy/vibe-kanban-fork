# VIB-46 TASK-2: Propagate types, split `model_id`, regenerate TS

| Field | Value |
|---|---|
| Story / Parent | VIB-46 |
| TD | TD-001 §2.2, §3, §5 |
| Status | ready |
| Size | S (<1d) |
| Components | `crates/executors`, `crates/api-types`, `shared/types.ts` |
| Type | enhancement |

## Scope
- Add `context_variant_id` to `ExecutorConfig`.
- Custom serde deserializer that splits legacy `model_id = "opus[1m]"` into the pair on read.
- Regenerate `shared/types.ts`. No frontend logic change in this task — only the type surface.

## Files
- `crates/executors/src/profile.rs` (`ExecutorConfig` + `has_overrides`)
- `crates/server/src/bin/generate_types.rs` (re-run only — no source edit unless a missing export forces it)
- `shared/types.ts` (regenerated artifact)

## Deliverables
- [ ] Add `context_variant_id: Option<String>` to `ExecutorConfig` (`#[serde(default, skip_serializing_if = "Option::is_none")]`).
- [ ] Update `has_overrides()` to include the new field.
- [ ] Implement a custom deserializer (or `#[serde(deserialize_with)]` on `model_id` plus a `post_deserialize` step) that recognizes `^(.+)\[([^\]]+)\]$` in `model_id` and splits into `(model_id, context_variant_id)` when the latter is `None`.
- [ ] Round-trip test: `serde_json::from_str` of `{"executor":"CLAUDE_CODE","model_id":"opus[1m]"}` yields `model_id="opus", context_variant_id=Some("1m")`.
- [ ] Round-trip test: re-serializing the result produces the canonical split form (no brackets).
- [ ] Run `pnpm run generate-types`; commit the resulting `shared/types.ts`.
- [ ] Add `ContextVariant` and `ModelOption` (or alias to `ModelInfo`) to `shared/types.ts` via the regen.

## Acceptance Criteria
- [ ] `pnpm run check` passes.
- [ ] `cargo test --workspace` passes (including the two new round-trip tests).
- [ ] No TS source files are manually edited under `shared/`.
- [ ] Existing serialized configs in test fixtures (if any) load without error.
- [ ] `pnpm run generate-types:check` is clean (no diff).

## Notes
- DB migration is **not** required — the deserializer is the migration boundary.
- If the generator emits `ContextVariant` with PascalCase keys and you need camelCase, configure ts-rs the same way `ReasoningOption` is configured.
