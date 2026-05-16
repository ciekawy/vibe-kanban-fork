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

// VIB-162 — same-tab change channel. The browser `storage` event ONLY
// fires in OTHER tabs/windows, not the writing tab, so two `useSettings`
// consumers in the same tab (e.g. `App` reading `chatDensity` + the
// SettingsPanel writing it via a Dialog portal) won't observe each
// other's writes through `storage` alone. We emit a CustomEvent on
// `window` from `set()` and subscribe to it alongside `storage` in the
// hook's effect. Pre-VIB-162 there was only one consumer and this didn't
// matter; VIB-162 introduces the second consumer.
export const SETTINGS_CHANGE_EVENT = 'agent-shell:settings-change';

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
  // Always dispatch the same-tab event, even if storage write failed —
  // the in-memory state of other useSettings consumers must still
  // converge for this tab's session.
  try {
    window.dispatchEvent(
      new CustomEvent<Settings>(SETTINGS_CHANGE_EVENT, { detail: s }),
    );
  } catch {
    /* CustomEvent unsupported / dispatch refused — degrade silently */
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
    // VIB-162 — same-tab sync. `storage` only fires cross-tab, so two
    // consumers in the same tab need an in-process channel. The event
    // carries the full Settings snapshot in `detail`, but we treat it
    // as a "something changed" signal and re-read from storage for the
    // same parse-and-fallback path used elsewhere.
    const onSameTabChange = (): void => {
      const next = readSettingsFromStorage();
      setSettings((prev) =>
        prev.chatDensity === next.chatDensity ? prev : next,
      );
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(SETTINGS_CHANGE_EVENT, onSameTabChange);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(SETTINGS_CHANGE_EVENT, onSameTabChange);
    };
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
