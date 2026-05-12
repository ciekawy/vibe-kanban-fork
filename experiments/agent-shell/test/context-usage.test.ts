// VIB-149 — Unit coverage for the backend ContextUsage extractor and
// the frontend reducer's `context_usage` Custom-event handling.
//
// The critical invariants under test:
//   • `total_tokens` matches VK executor derivation:
//       input + cache_creation + cache_read + output
//     Cache-read tokens ARE counted toward the denominator.
//   • Categories not provided by the SDK render as `null` in the
//     breakdown (so the UI can distinguish "not measured" from "zero").
//   • Missing usage blob → returns null (no Custom event emitted).

import { describe, expect, it } from 'bun:test';
import { deriveContextUsage, contextWindowFor } from '../server/context-usage';
import { applyAgUiEvent } from '../web/runtime/reducer';
import { initialState } from '../web/runtime/types';

describe('deriveContextUsage (backend)', () => {
  it('returns null for missing or empty usage blob', () => {
    expect(deriveContextUsage(undefined, 200_000)).toBeNull();
    expect(deriveContextUsage(null, 200_000)).toBeNull();
    expect(deriveContextUsage({}, 200_000)).toBeNull();
    expect(deriveContextUsage({ input_tokens: 'not-a-number' }, 200_000)).toBeNull();
  });

  it('computes total_tokens as input + cache_creation + cache_read + output', () => {
    const info = deriveContextUsage(
      {
        input_tokens: 1000,
        output_tokens: 200,
        cache_creation_input_tokens: 300,
        cache_read_input_tokens: 4000,
      },
      200_000,
    );
    expect(info).not.toBeNull();
    expect(info?.total_tokens).toBe(1000 + 200 + 300 + 4000);
    expect(info?.model_context_window).toBe(200_000);
  });

  it('keeps unmeasured categories as null in breakdown', () => {
    const info = deriveContextUsage(
      {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 20,
        // cache_creation_input_tokens deliberately omitted
      },
      200_000,
    );
    expect(info?.breakdown).toMatchObject({
      system: null,
      tools: null,
      files: null,
      cache_creation: null,
    });
    expect(info?.breakdown?.messages).toBe(150); // 100 + 50
    expect(info?.breakdown?.cache_read).toBe(20);
  });
});

describe('contextWindowFor', () => {
  it('returns model-specific windows, falling back to 200K', () => {
    expect(contextWindowFor('claude-opus-4-7')).toBe(200_000);
    expect(contextWindowFor('claude-opus-4-7-1m')).toBe(1_000_000);
    expect(contextWindowFor(undefined)).toBe(200_000);
    expect(contextWindowFor('claude-future-model')).toBe(200_000);
  });
});

describe('reducer — Custom { name: "context_usage" }', () => {
  it('updates state.contextUsage on a well-shaped payload', () => {
    const next = applyAgUiEvent(initialState, {
      type: 'Custom',
      name: 'context_usage',
      value: {
        total_tokens: 5000,
        model_context_window: 200_000,
        breakdown: { system: null, messages: 5000, tools: null, files: null, cache_read: 0, cache_creation: 0 },
      },
    });
    expect(next.contextUsage?.total_tokens).toBe(5000);
    expect(next.contextUsage?.model_context_window).toBe(200_000);
    expect(next.contextUsage?.breakdown?.messages).toBe(5000);
  });

  it('ignores malformed context_usage payloads', () => {
    const next = applyAgUiEvent(initialState, {
      type: 'Custom',
      name: 'context_usage',
      value: { total_tokens: 'not-a-number' },
    });
    expect(next.contextUsage).toBeUndefined();
  });

  it('preserves existing usage when the new payload is invalid', () => {
    const seeded = applyAgUiEvent(initialState, {
      type: 'Custom',
      name: 'context_usage',
      value: { total_tokens: 100, model_context_window: 200_000 },
    });
    const next = applyAgUiEvent(seeded, {
      type: 'Custom',
      name: 'context_usage',
      value: null,
    });
    expect(next.contextUsage?.total_tokens).toBe(100);
  });
});
