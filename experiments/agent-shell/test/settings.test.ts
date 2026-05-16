// VIB-161 — settings runtime tests. Pure-function coverage of the
// localStorage round-trip + malformed-value fallback. The React hook
// (`useSettings`) is exercised by the upcoming e2e spec; this unit
// suite asserts the underlying serialization contract.
//
// We use a minimal in-memory shim for `window.localStorage` rather
// than pulling in happy-dom — bun:test runs without a DOM, and the
// only browser surface we touch is `getItem`/`setItem`. Restoring
// `globalThis.window` after each test keeps other tests in this file
// hermetic.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  _readSettingsForTest,
} from '../web/runtime/settings.ts';

interface FakeStorage {
  store: Record<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function makeFakeWindow(initial?: Record<string, string>): {
  window: { localStorage: FakeStorage };
  storage: FakeStorage;
} {
  const store: Record<string, string> = { ...(initial ?? {}) };
  const storage: FakeStorage = {
    store,
    getItem(key) {
      return key in store ? store[key]! : null;
    },
    setItem(key, value) {
      store[key] = value;
    },
    removeItem(key) {
      delete store[key];
    },
  };
  return { window: { localStorage: storage }, storage };
}

describe('settings runtime', () => {
  // The module reads `typeof window === 'undefined'` — we install a
  // shim onto `globalThis` so the same code path lights up under
  // bun:test (which has no DOM).
  let originalWindow: unknown;

  beforeEach(() => {
    originalWindow = (globalThis as { window?: unknown }).window;
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('returns defaults when no value is stored', () => {
    const fake = makeFakeWindow();
    (globalThis as { window?: unknown }).window = fake.window;
    expect(_readSettingsForTest()).toEqual(DEFAULT_SETTINGS);
  });

  it('reads a valid persisted value', () => {
    const fake = makeFakeWindow({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({ chatDensity: 'compact' }),
    });
    (globalThis as { window?: unknown }).window = fake.window;
    expect(_readSettingsForTest().chatDensity).toBe('compact');
  });

  it('falls back to defaults on malformed JSON', () => {
    const fake = makeFakeWindow({ [SETTINGS_STORAGE_KEY]: '{not json' });
    (globalThis as { window?: unknown }).window = fake.window;
    expect(_readSettingsForTest()).toEqual(DEFAULT_SETTINGS);
  });

  it('drops unknown enum values silently', () => {
    const fake = makeFakeWindow({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({ chatDensity: 'whatever' }),
    });
    (globalThis as { window?: unknown }).window = fake.window;
    expect(_readSettingsForTest().chatDensity).toBe(
      DEFAULT_SETTINGS.chatDensity,
    );
  });

  it('ignores non-object payloads', () => {
    const fake = makeFakeWindow({
      [SETTINGS_STORAGE_KEY]: JSON.stringify(42),
    });
    (globalThis as { window?: unknown }).window = fake.window;
    expect(_readSettingsForTest()).toEqual(DEFAULT_SETTINGS);
  });

  it('returns defaults when window is undefined (SSR-safe)', () => {
    delete (globalThis as { window?: unknown }).window;
    expect(_readSettingsForTest()).toEqual(DEFAULT_SETTINGS);
  });
});
