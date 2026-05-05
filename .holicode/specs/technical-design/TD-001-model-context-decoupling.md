# TD-001: Model / Context-Window Decoupling and Thinking-Block Visibility

**Type:** Technical Design
**Status:** Draft
**Created:** 2026-05-05
**Lead:** ciekawy/vibe-kanban fork (HoliCode SDD)
**Parent issue:** VIB-46 — Enable chain-of-thought display for all Claude models and custom agent profiles
**Foundation for:** VIB-62 (GPT 5.5), VIB-63 (OpenCode) — both reuse the model/context-window separation defined here.

---

## 1. Problem Statement

Three independent symptoms surfaced through VIB-46 trace back to the same root cause: the data model for "selected model" conflates three orthogonal concerns into one string ID.

### 1.1 Custom agent profiles do not show thinking blocks
The Claude executor only passes `--effort` to the Claude CLI when `ClaudeCode.effort` is `Some(_)` (`crates/executors/src/executors/claude.rs:181-183`). Without `--effort`, Claude CLI does not enable extended thinking and no `thinking` content blocks are emitted upstream. The frontend renders `thinking` entries unconditionally (`DisplayConversationEntry.tsx:372-387`), so the visible bug ("no thinking shown") is purely a function of whether the executor requested it.

When the user picks a built-in profile with a base model (`opus`, `sonnet`), the model selector exposes reasoning options because `supports_effort()` (`claude.rs:274`) returns true for IDs containing `"opus"` or `"sonnet"`. When the user picks a **custom agent profile** (`--agent`), the variant flow does not propagate a `reasoning_id` into `ExecutorConfig`, so `effort` stays `None`, `--effort` is omitted, and thinking is silently disabled.

### 1.2 Opus 4.7 is not selectable
The hard-coded model list in `default_discovered_options()` (`claude.rs:279-284`) only contains `opus`, `opus[1m]`, `sonnet`, `haiku`. Opus 4.7 has no entry, so workspaces cannot target it.

### 1.3 Context size is encoded in the model ID
`opus[1m]` is a single string that simultaneously identifies a model family **and** a context-window variant. Consequences:
- New context variants require new ID strings (`opus[1m]`, `sonnet[1m]`, `opus-4-7[1m]`, …) — the variant matrix grows multiplicatively with model count.
- `supports_effort(id)` and any other capability check has to substring-match on the encoded ID, which is brittle.
- Storage: workspace configs persist `model_id: "opus[1m]"`. Migrating to a new schema must keep these strings working.
- Other executors (OpenCode, GPT — VIB-62 / VIB-63) will hit the same problem, so the abstraction needs to be solved here, once.

---

## 2. Proposed Data Model

Introduce a first-class **`ModelOption`** that carries a model identity plus an explicit list of context-window variants. The selected variant is communicated separately from the model ID.

### 2.1 Rust shape (`crates/executors/src/model_selector.rs`)

```rust
/// One context-window variant available for a model.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ContextVariant {
    /// Stable identifier, e.g. "default", "1m".
    pub id: String,
    /// Human label, e.g. "Default", "1M context".
    pub label: String,
    /// Approximate token capacity (used by token-usage gauge / context-usage UI).
    pub token_capacity: u64,
    #[serde(default)]
    pub is_default: bool,
}

/// Replaces / extends `ModelInfo`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ModelOption {
    /// Stable model identifier (no context suffix), e.g. "opus", "opus-4-7", "sonnet".
    pub id: String,
    /// Display name, e.g. "Opus 4.7".
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    /// Available context-window variants. Empty `Vec` means "no variants — single default".
    #[serde(default)]
    pub context_variants: Vec<ContextVariant>,
    /// Reasoning options (unchanged from current ModelInfo).
    #[serde(default)]
    pub reasoning_options: Vec<ReasoningOption>,
}
```

`ExecutorConfig` (`crates/executors/src/profile.rs:124-144`) gains one optional field:

```rust
pub struct ExecutorConfig {
    pub executor: BaseCodingAgent,
    pub variant: Option<String>,
    pub model_id: Option<String>,
    /// NEW: selected context-window variant (e.g. "1m"). None ⇒ model's default variant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_variant_id: Option<String>,
    pub agent_id: Option<String>,
    pub reasoning_id: Option<String>,
    pub permission_policy: Option<PermissionPolicy>,
}
```

For the Claude executor specifically, when `apply_overrides` runs, the legacy bracketed form is reconstructed locally into the `--model` argument while keeping `model_id` clean for storage:

```rust
// inside ClaudeCode::apply_overrides
let resolved_model = match (&cfg.model_id, &cfg.context_variant_id) {
    (Some(mid), Some(cv)) if cv != "default" => format!("{mid}[{cv}]"),
    (Some(mid), _) => mid.clone(),
    _ => return,
};
self.model = Some(resolved_model);
```

This keeps the Claude CLI invocation unchanged (it still receives `opus[1m]`) while the API/storage layer holds the values separately.

### 2.2 TypeScript shape (`shared/types.ts`, generated)

```ts
export type ContextVariant = {
  id: string;
  label: string;
  token_capacity: number;
  is_default: boolean;
};

export type ModelOption = {
  id: string;
  name: string;
  provider_id?: string | null;
  context_variants: Array<ContextVariant>;
  reasoning_options: Array<ReasoningOption>;
};

export type ExecutorConfig = {
  executor: BaseCodingAgent;
  variant?: string | null;
  model_id?: string | null;
  context_variant_id?: string | null; // NEW
  agent_id?: string | null;
  reasoning_id?: string | null;
  permission_policy?: PermissionPolicy | null;
};
```

`ModelInfo` is retained as a deprecated alias of `ModelOption` for one release to avoid a cliff; remove after VIB-62/VIB-63 land.

### 2.3 Default Claude model catalogue (post-change)

```rust
vec![
    ModelOption {
        id: "opus-4-7".into(), name: "Opus 4.7".into(),
        context_variants: vec![
            ContextVariant { id: "default".into(), label: "Default".into(),
                             token_capacity: 200_000, is_default: true },
            ContextVariant { id: "1m".into(), label: "1M context".into(),
                             token_capacity: 1_000_000, is_default: false },
        ],
        reasoning_options: effort_options.clone(),
        provider_id: None,
    },
    ModelOption { id: "opus".into(), name: "Opus".into(), /* same variants */ ..},
    ModelOption { id: "sonnet".into(), name: "Sonnet".into(), /* same variants */ ..},
    ModelOption { id: "haiku".into(), name: "Haiku".into(),
                  context_variants: vec![/* default only */],
                  reasoning_options: vec![], .. },
]
```

`supports_effort()` becomes a property of the `ModelOption` (`!reasoning_options.is_empty()`) rather than a substring match on the ID.

---

## 3. System Boundaries

### 3.1 What changes in Rust
| Crate | File | Change |
|---|---|---|
| `executors` | `model_selector.rs` | Introduce `ContextVariant`, `ModelOption`. Keep `ModelInfo` as deprecated alias (or replace and update all callers). |
| `executors` | `executors/claude.rs` | Replace flat model array (`L279-284`) with `ModelOption` catalogue including Opus 4.7 and explicit context variants. Remove substring-based `supports_effort`. Reconstruct `model[ctx]` string for CLI invocation in `apply_overrides` / `build_command_builder`. |
| `executors` | `profile.rs` | Add `context_variant_id: Option<String>` to `ExecutorConfig`. Update `has_overrides()`. Add deserializer that accepts legacy `model_id: "opus[1m]"` and splits into `(model_id="opus", context_variant_id="1m")` for forward storage. |
| `api-types` | re-export only | No new types here — `ExecutorConfig`/`ModelOption` already flow through ts-rs. |

### 3.2 What changes in TypeScript
| Package | File | Change |
|---|---|---|
| `shared/types.ts` | regenerated | New `ModelOption`, `ContextVariant`, updated `ExecutorConfig`. |
| `web-core/src/shared/lib/modelSelector.ts` | `getSelectedModel`, helpers | Lookup by `(model_id, context_variant_id)` pair. New helper `getDefaultContextVariant(model)`. |
| `web-core/src/shared/components/ModelSelectorContainer.tsx` | UI | Render context variants as a secondary control next to the model dropdown when `context_variants.length > 1`. |
| `web-core/src/features/workspace-chat/ui/DisplayConversationEntry.tsx` | none | No change — `case 'thinking'` already renders unconditionally. |
| `packages/ui/src/components/ContextUsageGauge.tsx` | minor | Drive `model_context_window` from the resolved `ContextVariant.token_capacity` instead of guessing from the model-ID suffix. |

### 3.3 What does **not** change
- Wire-format to the Claude CLI (still receives `--model opus[1m]`).
- Database schema for stored configs (legacy strings still accepted via the splitting deserializer).
- `BaseCodingAgent`, `ExecutorProfileId`, profile/variant flow.
- Any other executor crate (out of scope — see §8).

---

## 4. Thinking-Block Visibility Fix

### 4.1 Where the bug actually lives
The frontend has **no gating** on thinking entries. `DisplayConversationEntry.tsx:372-387` renders any `NormalizedEntry` whose `entry_type.type === 'thinking'`, and `aggregateConsecutiveEntries` (`packages/web-core/src/shared/lib/aggregateEntries.ts`) only collapses thinking entries from previous turns into a `ChatCollapsedThinking` group — it never drops them.

The actual gate is at the executor invocation: when `ClaudeCode.effort` is `None`, `claude.rs:181-183` does **not** append `--effort`, Claude CLI omits extended thinking, and no thinking content blocks are produced. With custom agent profiles, the variant carries `--agent` but the UI does not present a reasoning selector, so `effort` stays `None`.

### 4.2 Fix — guarantee that every Claude run requests reasoning
Two changes, both in `crates/executors/src/executors/claude.rs`:

1. **Default effort** — when `self.effort` is `None` after `apply_overrides`, default to `ClaudeEffort::High` before building the command. This makes thinking the default, matching the upstream Claude Code CLI default behavior.
2. **Decouple effort from model substring** — `supports_effort` becomes a property derived from the `ModelOption.reasoning_options` list (see §2.3). Custom agents inherit the model's reasoning options, so the UI can offer a reasoning selector for `--agent`-based variants too.

After these changes the rendering path requires no edits — once thinking entries arrive, they render.

### 4.3 Why not toggle on the frontend
Adding an explicit visible/hidden flag for thinking on the frontend would mask the real defect (thinking never being requested) and add a user-facing toggle for behavior that should be on by default.

---

## 5. Backwards Compatibility

| Scenario | Behavior |
|---|---|
| Existing workspace stores `executor_config.model_id = "opus[1m]"` | The custom serde deserializer for `ExecutorConfig` matches the bracket pattern and rewrites in-memory to `model_id = "opus"`, `context_variant_id = "1m"`. On next save, the canonical split form is persisted. |
| Existing workspace stores `executor_config.model_id = "opus"` | Loaded as `model_id = "opus"`, `context_variant_id = None`. Default variant is resolved at command-build time → identical CLI invocation. |
| `default_profiles.json` user override files containing `"model": "opus[1m]"` (under `ClaudeCode` flat config) | The `ClaudeCode` struct keeps its single `model: Option<String>` field; user override files do not move. The split lives only at the `ExecutorConfig` boundary. |
| Old frontend builds talking to new backend | Backend still emits `model_id = "opus"` and a separate `context_variant_id`. Old frontend ignores the new field and works with the bare model ID — falls back to the model's default context variant on the CLI. |
| New frontend talking to old backend | Old backend returns `ModelInfo` (no `context_variants` field). Frontend treats absence as a single-variant model. |

No DB migration is required. A one-line "soft migration" runs at `ExecutorConfig` deserialize time.

---

## 6. Quality Attributes

- **No regression for existing workspaces**: legacy `opus[1m]`-style strings still parse, still pass to the CLI verbatim. Verified by §5 deserializer behavior plus a unit test asserting CLI command equality.
- **Thinking is always visible when the executor produces thinking entries**: §4.2 makes `--effort` always present; the frontend already renders unconditionally.
- **Cross-executor reuse**: VIB-62 (GPT 5.5) and VIB-63 (OpenCode) gain `ModelOption.context_variants` for free — they only need to populate the catalogue.
- **Observability**: no new logging required; existing executor command tracing already shows the resolved `--model` argument.
- **Performance**: zero runtime impact (one extra `Option` field, one string-format on command build).

---

## 7. Risks and Trade-offs

| Risk | Mitigation |
|---|---|
| Splitting model_id breaks a downstream consumer of the bracket form (analytics, telemetry, support tools). | Canonicalize on serialize: when the bracket form is needed (e.g. logs), reconstruct it from the pair via a `display_model_id()` helper. |
| Defaulting `effort` to `High` increases token spend / latency for users who previously had no effort set. | Acceptable trade-off — VIB-46 is explicitly about making thinking visible. Reasoning selector still lets users dial it down. Consider `Medium` as the default if cost feedback warrants. |
| Frontend stores recently-used models keyed by `opus[1m]` (`ExecutorRecentModels`). | Migration: on read, split the key and re-key on next write. Document in the implementation task. |
| Two ways to express "1M context" (legacy string vs. new field) coexist for one release. | Add a unit test that round-trips both forms through `ExecutorConfig` serde and asserts CLI command equality. |
| `ModelInfo` -> `ModelOption` rename ripples into `ts-rs` generated types and any external consumer. | Keep `ModelInfo` as a `pub type ModelInfo = ModelOption;` alias for one release; flag for removal in VIB-62/VIB-63. |

---

## 8. Out of Scope

- **VIB-63 — OpenCode model catalogue**: will populate `ModelOption.context_variants` for OpenCode-provided models; tracked separately.
- **VIB-62 — GPT 5.5 / OpenAI executor**: same pattern, separate task.
- **Database schema changes**: none required; deferred until a future cross-executor migration.
- **Per-variant token-usage UI redesign**: `ContextUsageGauge` only needs to read the resolved `token_capacity`; visual redesign is not part of this TD.
- **Removing the `[xxx]` bracket convention from the Claude CLI invocation**: the CLI still consumes that form; we only stop storing it.

---

## 9. Notes

- **Source:** VIB-46 issue body, code review of `crates/executors/src/executors/claude.rs` (Opus model catalogue, effort plumbing) and `packages/web-core/src/features/workspace-chat/ui/DisplayConversationEntry.tsx` (rendering path).
- **Related:** `.holicode/state/systemPatterns.md`, `.holicode/state/WORK_SPEC.md`.
- **Implementation plan:** `.holicode/specs/tasks/VIB-46-TASK-{1..5}.md`.
