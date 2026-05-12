// VIB-149 — extract a `ContextUsageInfo` payload from Claude stream-json
// `usage` blobs and emit it as a `Custom` AG-UI event (per A3 §4 backend-
// contract: a separate ActivityDelta-style event, NOT nested inside
// RunFinished).
//
// `total_tokens` is the authoritative gauge denominator. It mirrors VK's
// derivation in `crates/executors/src/executors/claude.rs:1853-1858`:
//
//   total = input_tokens
//         + cache_creation_input_tokens
//         + cache_read_input_tokens
//         + output_tokens
//
// Cache-read tokens ARE counted in `total_tokens`; the `breakdown.cache_read`
// surface is purely informational (so users can see "how much of my context
// is served at cache-rate" — does NOT change semantics).
//
// `model_context_window` falls back to a per-model lookup; the server's env
// can override per-deployment if a future model isn't in the table yet.

import type { ContextUsageInfo, ContextUsageBreakdown } from '../shared/agui-types.ts';

interface ClaudeUsageBlob {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  cache_read_input_tokens?: unknown;
}

// Per-model context window. Conservative defaults; VK's `executor_meta` is
// the source-of-truth for real deployments. Anything not in this table
// falls back to the 200K default, which matches Anthropic's published
// context window for current Sonnet/Opus tiers.
const CONTEXT_WINDOWS: Record<string, number> = {
  'claude-opus-4-7': 200_000,
  'claude-opus-4-7-1m': 1_000_000,
  'claude-sonnet-4-6': 200_000,
  'claude-haiku-4-5-20251001': 200_000,
};

const DEFAULT_CONTEXT_WINDOW = 200_000;

export function contextWindowFor(model: string | undefined): number {
  if (!model) return DEFAULT_CONTEXT_WINDOW;
  return CONTEXT_WINDOWS[model] ?? DEFAULT_CONTEXT_WINDOW;
}

function readNonNegativeInt(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  return Math.floor(v);
}

// Returns null when the blob is missing every token field — distinguishes
// "no usage data yet" from "usage all-zero" (e.g. mid-stream message_start
// in some Claude versions emits only output_tokens).
export function deriveContextUsage(
  rawUsage: unknown,
  modelContextWindow: number,
): ContextUsageInfo | null {
  if (!rawUsage || typeof rawUsage !== 'object') return null;
  const u = rawUsage as ClaudeUsageBlob;
  const input = readNonNegativeInt(u.input_tokens);
  const output = readNonNegativeInt(u.output_tokens);
  const cacheCreation = readNonNegativeInt(u.cache_creation_input_tokens);
  const cacheRead = readNonNegativeInt(u.cache_read_input_tokens);
  if (
    input === null &&
    output === null &&
    cacheCreation === null &&
    cacheRead === null
  ) {
    return null;
  }
  // Authoritative `total_tokens` — matches VK's claude.rs derivation. Sums
  // every present component (treat missing as zero for the sum, but the
  // breakdown still carries `null` so the UI can distinguish "not measured").
  const total =
    (input ?? 0) +
    (output ?? 0) +
    (cacheCreation ?? 0) +
    (cacheRead ?? 0);
  // Per A3 §4: `messages` is informational — Claude's `input_tokens` +
  // `output_tokens`, which is the non-cached input (system prompt, tool
  // defs, message bodies, file content) plus assistant output. The
  // popover labels this row "input + output" to avoid implying it
  // represents only user/assistant message bodies. `tools`/`system`/
  // `files` are not separable from the Claude SDK alone, so they stay
  // null in v0.1.
  const messages =
    input === null && output === null ? null : (input ?? 0) + (output ?? 0);
  const breakdown: ContextUsageBreakdown = {
    system: null,
    messages,
    tools: null,
    files: null,
    cache_read: cacheRead,
    cache_creation: cacheCreation,
  };
  return {
    total_tokens: total,
    model_context_window: modelContextWindow,
    breakdown,
  };
}
