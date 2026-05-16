// VIB-161 — user-facing settings: typed shape, defaults, and `useSettings`
// hook backed by `localStorage` (per-browser persistence; multi-device
// sync deferred to v0.2+). The shape is intentionally minimal in v1 —
// just enough to land the panel infrastructure end-to-end with a
// real, persisted toggle. Real settings (density, theme, etc.) ride
// in on follow-up issues (VIB-162 for density).
//
// Storage shape (key: `agent-shell.settings.v1`):
//   {
//     "chatDensity": "normal" | "compact",  // VIB-162 placeholder
//     ...future fields
//   }
//
// v2 migration plan (NOT implemented):
//   - bump key to `agent-shell.settings.v2` when shape changes
//     non-additively; read v1 on first mount, migrate, then write v2.
//   - server-persisted settings sit behind the same `useSettings` hook;
//     the storage adapter swap is the only diff for callers.

import { useCallback, useEffect, useState } from 'react';

export const SETTINGS_STORAGE_KEY = 'agent-shell.settings.v1';

export type ChatDensity = 'normal' | 'compact';

export interface Settings {
  // Placeholder toggle wired in v1 to validate end-to-end persistence.
  // The actual density rendering lands in VIB-162.
  chatDensity: ChatDensity;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  chatDensity: 'normal',
};

// Narrow guard for the persisted shape. Anything that doesn't pass
// falls back silently to defaults — a malformed `localStorage` blob
// (manual edit, partial v0→v1 upgrade) should never crash the surface.
function isChatDensity(v: unknown): v is ChatDensity {
  return v === 'normal' || v === 'compact';
}

function readSettingsFromStorage(): Settings {
  if (typeof window === 'undefined') return { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SETTINGS };
    const obj = parsed as Record<string, unknown>;
    return {
      chatDensity: isChatDensity(obj.chatDensity)
        ? obj.chatDensity
        : DEFAULT_SETTINGS.chatDensity,
    };
  } catch {
    // Disabled storage, JSON parse failure, or quota error — fall back
    // to defaults. The user's untouched session still loads.
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettingsToStorage(s: Settings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Storage disabled / quota exceeded — settings still apply for this
    // tab via in-memory state; we just can't persist across reloads.
  }
}

export interface UseSettingsResult {
  settings: Settings;
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

// `useSettings` — read settings from `localStorage` on mount (lazy
// initialiser), write through on each `set()` call. No useEffect for
// persistence so the project's strict `react-hooks/set-state-in-effect`
// posture stays clean.
//
// Cross-tab sync: a `storage` event listener picks up writes from
// another tab and updates the in-memory copy so two open shells stay
// coherent. Writes from THIS tab are de-duped by comparing values
// before applying.
export function useSettings(): UseSettingsResult {
  const [settings, setSettings] = useState<Settings>(readSettingsFromStorage);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e: StorageEvent): void => {
      if (e.key !== SETTINGS_STORAGE_KEY) return;
      // Re-read from storage rather than parsing `e.newValue` directly —
      // keeps a single parse path with the same fallback semantics.
      const next = readSettingsFromStorage();
      setSettings((prev) =>
        prev.chatDensity === next.chatDensity ? prev : next,
      );
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const set = useCallback<UseSettingsResult['set']>((key, value) => {
    setSettings((prev) => {
      if (prev[key] === value) return prev;
      const next = { ...prev, [key]: value };
      writeSettingsToStorage(next);
      return next;
    });
  }, []);

  return { settings, set };
}

// Test seam — read the current persisted shape without mounting the
// hook. Useful in unit tests that assert the localStorage round-trip
// without rendering React.
export function _readSettingsForTest(): Settings {
  return readSettingsFromStorage();
}
