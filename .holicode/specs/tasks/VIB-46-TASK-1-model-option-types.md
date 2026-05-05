# VIB-46 TASK-1: Define `ModelOption` + `ContextVariant`; refresh Claude model catalogue

| Field | Value |
|---|---|
| Story / Parent | VIB-46 |
| TD | TD-001 §2, §4.2 |
| Status | ready |
| Size | XS (<2h) |
| Components | `crates/executors` |
| Type | enhancement |

## Scope
Backend-only Rust types and Claude executor catalogue. Source-string CLI invocation untouched.

## Files
- `crates/executors/src/model_selector.rs`
- `crates/executors/src/executors/claude.rs` (function `default_discovered_options`, `apply_overrides`, `build_command_builder`)

## Deliverables
- [ ] Add `ContextVariant { id, label, token_capacity, is_default }` struct with `TS, Serialize, Deserialize`.
- [ ] Introduce `ModelOption` (initial form: keep `ModelInfo` as `pub type ModelInfo = ModelOption;` alias).
- [ ] Replace flat `(id, name)` model array with explicit `ModelOption` catalogue containing: `opus-4-7`, `opus`, `sonnet`, `haiku`. Each model with reasoning support gets `context_variants = [default, 1m]`; haiku gets `[default]`.
- [ ] Replace `supports_effort(id)` substring check with `model.reasoning_options.is_empty() == false`.
- [ ] In `ClaudeCode::apply_overrides`, when both `model_id` and (a non-default) `context_variant_id` are set, format `self.model = Some(format!("{model_id}[{ctx}]"))`. Otherwise just `model_id`.
- [ ] Default `self.effort` to `ClaudeEffort::High` when `apply_overrides` leaves it as `None` (TD-001 §4.2).

## Acceptance Criteria
- [ ] `cargo test --workspace` passes.
- [ ] New unit test: `ExecutorConfig { model_id: "opus", context_variant_id: Some("1m"), .. }` produces a CLI command containing `--model opus[1m]` (verify via `build_command_builder`).
- [ ] New unit test: `ExecutorConfig` with `model_id: "opus"` and `context_variant_id: None` produces `--model opus` (no brackets).
- [ ] New unit test: a `ClaudeCode` instance with `effort: None` after `apply_overrides` ends up with `effort: Some(High)` after the defaulting step.
- [ ] Opus 4.7 is present in the discovered model catalogue.
- [ ] `pnpm run lint` (Rust clippy half) passes.

## Notes
- Do **not** regenerate TS types in this task — that is TASK-2.
- Do not move the bracket reconstruction down into `build_command_builder` if it complicates testing; keeping it in `apply_overrides` is fine.
