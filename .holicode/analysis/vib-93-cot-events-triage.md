# VIB-93 CoT Events Triage

Date: 2026-05-08

Scope: research-only triage for missing reasoning / thinking streaming in `@ciekawy/vibe-kanban@0.1.50-rc.7`, focused on the Codex and Claude executors. No Rust changes were applied in this session.

## Section 1 — Codex side

Primary upstream source:

- `codex-protocol` pinned tag: <https://github.com/openai/codex/blob/rust-v0.128.0/codex-rs/protocol/src/protocol.rs>
- Emission path: <https://github.com/openai/codex/blob/rust-v0.128.0/codex-rs/core/src/session/turn.rs>
- Legacy fan-out path: <https://github.com/openai/codex/blob/rust-v0.128.0/codex-rs/core/src/session/mod.rs>

Local normalizer under review:

- [`crates/executors/src/executors/codex/normalize_logs.rs`](../../crates/executors/src/executors/codex/normalize_logs.rs)

### 1.1 Reasoning-adjacent `EventMsg` variants in `rust-v0.128.0`

The variants below are the ones whose names plausibly relate to reasoning, thinking, or model-side deliberation.

| Variant | Struct shape | Upstream emission path / condition | Explicitly handled in local normalizer? | Suspect for VIB-93? |
|---|---|---|---|---|
| `AgentReasoning` | `AgentReasoningEvent { text: String }` | Legacy event synthesized from persisted `ReasoningItem.summary_text` in `protocol/src/items.rs`. Final summary blocks, not incremental stream. | Yes. `normalize_logs.rs:712-716` | Medium. Final-only, not the live stream carrier. |
| `AgentReasoningDelta` | `AgentReasoningDeltaEvent { delta: String }` | Legacy event synthesized from canonical `ReasoningContentDelta` via `HasLegacyEvent`, then re-sent by `session/mod.rs:1490-1496`. | Yes. `normalize_logs.rs:701-705` | Low/Medium. Upstream currently fans this out unconditionally, which weakens it as the primary failure mode. |
| `AgentReasoningRawContent` | `AgentReasoningRawContentEvent { text: String }` | Legacy final raw reasoning content from `ReasoningItem.raw_content`; only emitted when `show_raw_agent_reasoning` is enabled. | No. Ignored at `normalize_logs.rs:1448` | Low for default UX; relevant only when raw reasoning is enabled. |
| `AgentReasoningRawContentDelta` | `AgentReasoningRawContentDeltaEvent { delta: String }` | Legacy streamed raw reasoning delta synthesized from canonical `ReasoningRawContentDelta`; only useful when raw reasoning is surfaced. | No. Ignored at `normalize_logs.rs:1449` | Medium. If some models only expose raw reasoning text, this client drops it. |
| `AgentReasoningSectionBreak` | `AgentReasoningSectionBreakEvent { item_id: String, summary_index: i64 }` | Sent on `ResponseEvent::ReasoningSummaryPartAdded` in `core/src/session/turn.rs:2173-2180`. Marks a new reasoning-summary section. | Partially. `normalize_logs.rs:718-723` just clears state; no UI artifact. | Low/Medium. Not sufficient alone to blank the panel, but it can affect segmentation. |
| `ReasoningContentDelta` | `ReasoningContentDeltaEvent { thread_id, turn_id, item_id, delta, summary_index }` | Canonical streamed reasoning-summary text. Sent directly from `ResponseEvent::ReasoningSummaryDelta` in `core/src/session/turn.rs:2155-2168`. Also mapped to legacy `AgentReasoningDelta` by `HasLegacyEvent`. | No. Ignored at `normalize_logs.rs:1465` | Medium. Risky long-term, but not the strongest immediate culprit while unconditional legacy fan-out remains in place. |
| `ReasoningRawContentDelta` | `ReasoningRawContentDeltaEvent { thread_id, turn_id, item_id, delta, content_index }` | Canonical streamed raw reasoning text. Sent directly from `ResponseEvent::ReasoningContentDelta` in `core/src/session/turn.rs:2185-2198`. Also mapped to legacy `AgentReasoningRawContentDelta`. | No. Ignored at `normalize_logs.rs:1466` | Medium/High. Strong suspect if newer models produce raw reasoning without usable summary deltas. |
| `ModelVerification` | `ModelVerificationEvent { verifications: Vec<ModelVerification> }` | Emitted via `emit_model_verification()` in `core/src/session/mod.rs:2457-2466` when backend wants extra account verification. Not a reasoning text carrier. | No explicit arm; falls through wildcard. | Low. Reasoning-adjacent by name only. |
| `GuardianAssessment` | `GuardianAssessmentEvent { id, target_item_id, turn_id, status, risk_level, user_authorization, rationale, decision_source, action }` | Emitted by guardian approval-review lifecycle in `core/src/guardian/review.rs` before and after reviewed actions. Not model reasoning content. | No explicit arm; falls through wildcard. | Low. Safety-review state, not thinking text. |

### 1.2 Important local mismatch

The current Codex normalizer still treats the legacy `AgentReasoning*` events as the primary surface:

- `AgentReasoningDelta` -> `Thinking` entry update at [`normalize_logs.rs:701-705`](../../crates/executors/src/executors/codex/normalize_logs.rs)
- `AgentReasoning` -> final `Thinking` entry at [`normalize_logs.rs:712-716`](../../crates/executors/src/executors/codex/normalize_logs.rs)

But the same file explicitly ignores the canonical v0.128.0 streamed variants:

- `ReasoningContentDelta` ignored at [`normalize_logs.rs:1465`](../../crates/executors/src/executors/codex/normalize_logs.rs)
- `ReasoningRawContentDelta` ignored at [`normalize_logs.rs:1466`](../../crates/executors/src/executors/codex/normalize_logs.rs)

And then everything else is silently dropped by the new wildcard:

- wildcard comment and arm at [`normalize_logs.rs:1495-1499`](../../crates/executors/src/executors/codex/normalize_logs.rs)

### 1.3 Interpretation

Evidence-backed reading:

- Upstream `codex` now has canonical reasoning streams (`ReasoningContentDelta`, `ReasoningRawContentDelta`) and still emits legacy mirrors afterward.
- For `ReasoningContentDelta`, that legacy fan-out is unconditional in the inspected upstream code: `HasLegacyEvent` always yields `AgentReasoningDelta`, and `session/mod.rs:1490-1496` sends both the canonical event and the legacy mirror on the same channel.
- That means the local `AgentReasoningDelta` arm at [`normalize_logs.rs:701-705`](../../crates/executors/src/executors/codex/normalize_logs.rs) should still populate the `Thinking` panel for any model that emits summary reasoning deltas.

Inference:

- The more plausible Codex-side failure mode is raw-vs-summary emission, not canonical-vs-legacy summary handling:
  - if a non-default model emits `ReasoningRawContentDelta` but no `ReasoningContentDelta`,
  - then both the canonical raw delta (`normalize_logs.rs:1466`) and its unconditional legacy mirror `AgentReasoningRawContentDelta` (`normalize_logs.rs:1449`) are dropped,
  - which would match “final assistant message renders, thinking panel stays empty.”
- The executor is still structurally brittle after the v0.128.0 bump because canonical reasoning variants are ignored and the wildcard hides future drift, but the summary-delta path alone is not enough to explain the symptom from the code inspected here.

## Section 2 — Claude side

Local sources:

- [`crates/executors/src/executors/claude.rs`](../../crates/executors/src/executors/claude.rs)

There is no separate `claude/normalize_logs.rs` in this tree; normalization lives inside `ClaudeLogProcessor` in `claude.rs`.

### 2.1 How thinking deltas are normalized

The Claude executor consumes the CLI `--output-format=stream-json` format and normalizes it in-process:

- `ClaudeCode::normalize_logs()` starts `ClaudeLogProcessor::process_logs()` at [`claude.rs:453-471`](../../crates/executors/src/executors/claude.rs)
- Stream events are parsed as `ClaudeJson::StreamEvent { event, .. }` and handled in [`claude.rs:1794-1869`](../../crates/executors/src/executors/claude.rs)
- `content_block_start` stores either `Text` or `Thinking` state via `StreamingContentState::from_content_block()` at [`claude.rs:2263-2276`](../../crates/executors/src/executors/claude.rs)
- `content_block_delta` supports only:
  - `text_delta`
  - `thinking_delta`
  - `signature_delta` for thinking verification, intentionally ignored for display
  in [`claude.rs:2295-2308`](../../crates/executors/src/executors/claude.rs)
- Thinking content becomes `NormalizedEntryType::Thinking` via:
  - `ClaudeContentItem::Thinking` -> [`claude.rs:1116-1123`](../../crates/executors/src/executors/claude.rs)
  - streaming reconstruction -> [`claude.rs:2320-2326`](../../crates/executors/src/executors/claude.rs)

### 2.2 Model-ID-dependent logic

There are only two notable model-dependent branches related to reasoning:

1. Implicit effort enablement

- `model_supports_reasoning(model_id)` returns `true` only when the string contains `"opus"` or `"sonnet"` at [`claude.rs:77-79`](../../crates/executors/src/executors/claude.rs)
- If true, the command builder injects `--effort high` by default at [`claude.rs:193-202`](../../crates/executors/src/executors/claude.rs)

Implication:

- `claude-opus-4-7` and `claude-opus-4-7[1m]` both pass this gate.
- `claude-haiku-4-5` does not.
- So Haiku can legitimately produce no thinking stream unless the user explicitly selects a reasoning level.

2. Model-ID normalization

- `apply_overrides()` special-cases only the legacy bare id `opus-4-7` -> `claude-opus-4-7`, then recomposes `model[variant]` when a non-default context variant is set at [`claude.rs:369-388`](../../crates/executors/src/executors/claude.rs)
- Discovery exposes:
  - `claude-opus-4-7`
  - `opus`
  - `sonnet`
  - `haiku`
  at [`claude.rs:310-349`](../../crates/executors/src/executors/claude.rs)

I did **not** find any branch that explicitly disables thinking normalization for `claude-opus-4-7`, `claude-opus-4-7[1m]`, or other non-default Opus IDs.

### 2.3 Claude-side weak spots

The parser is strict about reasoning block shapes:

- `ClaudeContentItem` recognizes only `text`, `thinking`, `tool_use`, `tool_result` at [`claude.rs:2501-2520`](../../crates/executors/src/executors/claude.rs)
- `ClaudeContentBlockDelta` recognizes only `text_delta`, `thinking_delta`, `signature_delta` at [`claude.rs:2552-2566`](../../crates/executors/src/executors/claude.rs)
- `ClaudeStreamEvent` and `ClaudeContentBlockDelta` have `Unknown` fallbacks that are effectively ignored, but `ClaudeContentItem` does not. Unknown content-block shapes can therefore fail the parent stream-event deserialization and surface as `ClaudeJson::Unknown`, which is rendered as a `SystemMessage` with the prefix `Unrecognized JSON message:` at [`claude.rs:2014-2026`](../../crates/executors/src/executors/claude.rs)

Implication:

- If newer Claude Code output for non-default models switched from `thinking` / `thinking_delta` to another reasoning block tag, this executor could either:
  - silently ignore unknown delta/event variants, or
  - surface `Unrecognized JSON message:` system messages when an unknown content-block type breaks stream-event deserialization.

Inference:

- That parser rigidity is a credible explanation for Opus 4.7 / 1M if the CLI emits a newer reasoning shape there.
- However, there is no direct repo evidence in this tree that `claude-opus-4-7[1m]` already does so. That part needs trace capture.

## Section 3 — Hypothesis ranking

### 1. Codex raw reasoning deltas are being dropped locally

Confidence: medium-high for Codex, low for Claude.

Evidence:

- Upstream `ReasoningRawContentDelta` is mirrored unconditionally to `AgentReasoningRawContentDelta`.
- Local normalizer ignores both the canonical raw event and its legacy mirror.
- VIB-90 introduced a silent-drop wildcard instead of exhaustiveness.
- By contrast, summary deltas already have a handled legacy mirror (`AgentReasoningDelta`), which weakens the “canonical summary delta is missing locally” story.

Dev-loop confirmation:

- Run a Codex session with `gpt-5.5` and trace raw JSON notifications.
- Confirm whether the trace contains `ReasoningRawContentDelta` / `AgentReasoningRawContentDelta` without `ReasoningContentDelta` / `AgentReasoningDelta`.
- If yes, the bug is local normalization of the raw-reasoning family, not summary handling.

### 2. Claude stream shape drift: newer models emit non-`thinking_delta` reasoning blocks

Confidence: medium.

Evidence:

- Local Claude parser accepts only `thinking` / `thinking_delta`.
- Unknown content-block shapes can produce `Unrecognized JSON message:` system messages instead of silent drops.
- This fits the “final message OK, thinking panel empty” symptom for non-default Opus if the CLI output shape changed by model or context variant.

Dev-loop confirmation:

- Run `claude-opus-4-7[1m]` with `--effort high`.
- Capture raw stream-json lines.
- If stream events contain non-`thinking_delta` reasoning blocks or the UI logs `Unrecognized JSON message:` system entries during streaming, the parser is the culprit.

### 3. Claude implicit-effort gating misses Haiku-family models

Confidence: medium for `haiku`, not explanatory for Opus.

Evidence:

- `model_supports_reasoning()` is hardcoded to `opus|sonnet`.
- `haiku` discovery exposes no reasoning options and gets no default `--effort high`.

Dev-loop confirmation:

- Run `claude-haiku-4-5` twice:
  - once with no explicit reasoning effort
  - once with explicit high effort if the CLI accepts it
- If only the second run emits `thinking_delta`, this is a separate Claude-model-capability/defaulting bug.

## Section 4 — Quick-win patches (DO NOT APPLY YET)

### Patch candidate 1: Codex normalize the raw-reasoning gap, not the summary stream

Files:

- [`crates/executors/src/executors/codex/normalize_logs.rs`](../../crates/executors/src/executors/codex/normalize_logs.rs)

Suggested edit:

- Do **not** naively add `ReasoningContentDelta` -> `thinking_append(delta)` while keeping the existing `AgentReasoningDelta` arm.
- Upstream currently sends both the canonical summary delta and its legacy mirror on the same channel, so that change would duplicate thinking text.
- Instead, target the actual gap:
  - handle **one** raw-reasoning representation only (`ReasoningRawContentDelta` or `AgentReasoningRawContentDelta`), or
  - add explicit dedupe before append if both representations must be accepted, using identity such as `item_id + content_index + delta`, or
  - if adopting canonical summary events, replace or dedupe the legacy summary path rather than handling both independently.

Pseudo-shape for a legacy-only raw-family path:

```rust
EventMsg::AgentReasoningRawContentDelta(AgentReasoningRawContentDeltaEvent { delta }) => {
    state.assistant = None;
    let (entry, index, is_new) = state.thinking_append(delta);
    upsert_normalized_entry(&msg_store, index, entry, is_new);
}
```

Why it is a quick win:

- It targets the family of events that is currently fully dropped and is a better fit for the symptom than the already-mirrored summary path.

### Patch candidate 2: Codex stop silently swallowing new reasoning-like variants

Files:

- [`crates/executors/src/executors/codex/normalize_logs.rs`](../../crates/executors/src/executors/codex/normalize_logs.rs)

Suggested edit:

- Replace the bare `_ => {}` with either:
  - an explicit ignore list plus a final warning log for unknown variants, or
  - a telemetry / system-message breadcrumb for previously unseen `EventMsg` names

Why it is a quick win:

- Even if it does not fix VIB-93 directly, it prevents this exact class of silent regression on the next protocol bump.

### Patch candidate 3: Claude harden reasoning support for non-default models

Files:

- [`crates/executors/src/executors/claude.rs`](../../crates/executors/src/executors/claude.rs)

Suggested edit options:

1. Expand `model_supports_reasoning()` to include known Haiku reasoning-capable IDs, or derive capability from discovered model metadata instead of string contains.
2. Extend `ClaudeContentItem` / `ClaudeContentBlockDelta` parsing to recognize any new reasoning block tags seen in trace capture, then normalize them into `NormalizedEntryType::Thinking`.
3. Add debug logging when a `content_block_start` or delta lands in `Unknown` during assistant streaming.

Why it is a quick win:

- It directly addresses the two Claude-specific brittleness points without a larger executor refactor.

## Provisional conclusion

The strongest concrete bug in-tree is on the Codex side: the local normalizer fully drops the raw-reasoning family (`ReasoningRawContentDelta` and `AgentReasoningRawContentDelta`), while the summary-delta path still has an unconditional upstream legacy mirror. On the Claude side, I found no Opus-specific filter, but I did find two brittle spots: strict `thinking_delta` parsing and a hardcoded implicit-effort allowlist that excludes Haiku-family models.

Retitle / re-scope recommendation:

- Keep VIB-93 title broadly as-is.
- If trace capture confirms both issues, split implementation into two fix tracks under the same ticket:
  - Codex: raw-reasoning normalization and unknown-event hardening
  - Claude: model-capability defaulting and/or new reasoning block parsing
