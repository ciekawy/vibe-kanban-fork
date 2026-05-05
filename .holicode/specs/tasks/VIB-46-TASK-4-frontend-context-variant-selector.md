# VIB-46 TASK-4: Frontend — split model + context-window into independent controls

| Field | Value |
|---|---|
| Story / Parent | VIB-46 |
| TD | TD-001 §3.2 |
| Status | ready |
| Size | S (<1d) |
| Components | `packages/web-core` |
| Depends on | TASK-2 (regenerated TS types must be present) |
| Type | enhancement |

## Scope
Use the new `ModelOption.context_variants` field to render context-window choice as a secondary control next to the model dropdown. Persist into `ExecutorConfig.context_variant_id`.

## Files
- `packages/web-core/src/shared/lib/modelSelector.ts`
- `packages/web-core/src/shared/components/ModelSelectorContainer.tsx`
- `packages/ui/src/components/ContextUsageGauge.tsx`
- `packages/web-core/src/shared/lib/recentModels.ts` *(if it exists; otherwise wherever `ExecutorRecentModels` is read/written)*

## Deliverables
- [ ] Update `getSelectedModel` to look up by `(model_id, context_variant_id)` pair; ignore the legacy bracket form (the deserializer now strips it before the value reaches the frontend).
- [ ] Add helper `getDefaultContextVariant(model: ModelOption): ContextVariant | null`.
- [ ] In `ModelSelectorContainer`, render a context-variant selector when `selectedModel.context_variants.length > 1`. Hide it when there is only the default variant. Selection updates `executor_config.context_variant_id`.
- [ ] When `ContextUsageGauge` reads `model_context_window`, source it from the resolved `ContextVariant.token_capacity` rather than hard-coded mapping.
- [ ] Migrate `ExecutorRecentModels` keys on read: if a stored key contains `[...]`, split into a base ID + variant.

## Acceptance Criteria
- [ ] `pnpm run check` and `pnpm run lint` pass.
- [ ] Manual: opening the workspace setup dialog with `opus` selected shows a context-variant selector with `Default` / `1M context` options.
- [ ] Manual: a workspace previously configured with `opus[1m]` opens with model="Opus" and context="1M context" pre-selected.
- [ ] Manual: switching context variants and re-saving persists `model_id="opus", context_variant_id="1m"` (verify via API response or local-storage inspection).
- [ ] Token-usage gauge reflects the correct capacity (200k vs 1M) after a context-variant switch.

## Notes
- Keep the dropdown UI stylistically consistent with the existing reasoning-effort selector.
- Translation strings: add `context_variant.default`, `context_variant.1m` in `i18n/locales/en/common.json`; other locales can fall back to English in this PR.
