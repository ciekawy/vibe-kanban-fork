// VIB-135 — session history picker. A toggle in the header opens a
// slide-in panel that lists past sessions returned by `GET /api/sessions`.
// Selecting a session navigates to `/sessions/<id>`; the existing
// `useAgentShellRuntime` mount path picks up the URL, GET-restores, and
// drives full history replay (VIB-118 + VIB-129).
//
// Navigation uses `window.location.assign` (full page load) rather than
// in-app key-bump remount: the runtime hook reads the URL once at mount,
// so a fresh load is the simplest way to trigger restore. Back button
// stays intact and the existing reload-restore E2E suite covers the
// resulting flow; no extra wiring needed.
//
// Mobile-first sizing — at 375px the panel takes the full width via the
// `width: min(360px, 100vw)` clamp in style.css (the 100vw branch wins
// at narrow widths), so there's no horizontal scroll on small viewports.
//
// Effect discipline — the project enforces `react-hooks/set-state-in-effect`
// strictly. The fetch effect kicks off an async IIFE whose synchronous
// prefix is empty (the first thing it does is `await fetch(...)`), and
// every setState call happens AFTER the first await with an `aborted`
// guard. Same pattern as `useAgentShellRuntime`'s restore-effect.
//
// Round-1 review fixes (VIB-135):
//   • The fetch effect uses an `AbortController` so a close→reopen race
//     can't strand the picker in perpetual "Loading…". The original
//     `fetchInFlight` ref guarded against double-fires within a single
//     open, but it survived effect tear-down: a close cleanup left the
//     ref `true` and the in-flight fetch's `aborted=true` branch
//     suppressed every setState; a follow-up reopen then bailed on the
//     ref guard, never refetched, and the drawer sat on `Loading…`
//     forever. Cancelling the prior fetch in cleanup means each open
//     unconditionally fires its own fetch; staleness is handled by the
//     per-effect `aborted` flag (older fetches whose cleanup ran can't
//     write into a newer effect's state).
//   • Released sessions render as DISABLED rows: `GET /api/sessions/:id`
//     only restores live in-memory sessions, so released ids 404 and the
//     existing runtime fallthrough creates a fresh unrelated session
//     (silently throwing away the user's intent to reopen a specific
//     transcript). Cold-restore from disk-persisted history is a
//     separate scope; until it lands the UI must mark these rows as
//     non-restorable.
//   • Drawer focus management: focus moves to the close button when the
//     panel opens and returns to the toggle when it closes. `aria-modal`
//     announces the dialog correctly to assistive tech. A full Tab trap
//     is intentionally deferred — implementing one without a vetted
//     helper is brittle, and the simpler focus move/restore covers the
//     common keyboard path.

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatRelativeTime } from './relativeTime';
import { RenameDialog } from './RenameDialog';

interface SessionSummary {
  id: string;
  cwd: string;
  started_at: number;
  last_active_at: number;
  turn_count: number;
  status: 'ready' | 'running' | 'failed' | 'released';
  // VIB-149 — optional user-set thread name.
  name?: string;
  // VIB-137 — `'vk'` rows are imported from a VK install's sessions/
  // tree and are read-only-but-openable. `'native'` rows behave per
  // pre-VIB-137 semantics. Absent on older server builds.
  source?: 'native' | 'vk';
}

interface SessionPickerProps {
  // The currently-bound session id (so it can be visually marked in the
  // list). Undefined when no session is bound yet (very brief mount
  // window before the runtime POSTs / restores).
  currentSessionId: string | undefined;
}

export function SessionPicker({ currentSessionId }: SessionPickerProps) {
  const [open, setOpen] = useState(false);
  // `sessions === undefined` doubles as the "loading" sentinel — the
  // first fetch flips it to an array (possibly empty). This avoids a
  // separate loading-flag setState in the synchronous prefix of the
  // effect (which would trip `react-hooks/set-state-in-effect`).
  const [sessions, setSessions] = useState<SessionSummary[] | undefined>();
  const [error, setError] = useState<string | undefined>();
  // VIB-149 — rename dialog state. `renameTarget` carries the session
  // being renamed (we render exactly one dialog instance; this picks
  // the row to edit). Nullable string sentinel avoids modelling open/
  // closed as a separate flag.
  const [renameTarget, setRenameTarget] = useState<SessionSummary | undefined>();
  // Refs for focus management on open/close — review round 1 (a11y).
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Re-fetch on every open. Keeps the list fresh after a turn completes
  // (live status flips from `running` → `ready`) without needing a poller.
  // `AbortController` cancels the in-flight request on cleanup so a
  // close→reopen sequence can't strand the picker on `Loading…` (review
  // round 1). Each effect run owns its own controller + aborted flag.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let aborted = false;
    void (async () => {
      try {
        const res = await fetch('/api/sessions?limit=200', {
          signal: controller.signal,
        });
        if (aborted) return;
        if (!res.ok) {
          setError(`HTTP ${res.status}`);
          setSessions([]);
          return;
        }
        const body = (await res.json()) as SessionSummary[];
        if (aborted) return;
        setError(undefined);
        setSessions(Array.isArray(body) ? body : []);
      } catch (err) {
        if (aborted) return;
        // AbortError is the expected signal when the user closes the
        // drawer mid-flight — suppress so it doesn't surface as a
        // user-visible "Failed to load sessions" message.
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : String(err));
        setSessions([]);
      }
    })();
    return () => {
      aborted = true;
      controller.abort();
    };
  }, [open]);

  // Close on Escape — common drawer affordance, costs ~5 lines.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Focus management: when the drawer opens, focus the close button so
  // keyboard users land inside the dialog; when it closes, restore focus
  // to the toggle. Skips the initial mount (no prior open state to
  // restore from). Setting state in an effect is forbidden by the
  // project's lint rule; calling DOM methods (`.focus()`) on a ref is
  // not state.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      wasOpen.current = true;
      // queueMicrotask gives React time to mount the dialog before we
      // try to focus its close button.
      queueMicrotask(() => closeRef.current?.focus());
    } else if (!open && wasOpen.current) {
      wasOpen.current = false;
      queueMicrotask(() => toggleRef.current?.focus());
    }
  }, [open]);

  const handleSelect = useCallback((id: string) => {
    if (typeof window === 'undefined') return;
    // Full navigation — the runtime reads the URL on mount and triggers
    // its GET-restore + replay path (VIB-118 + VIB-129).
    window.location.assign(`/sessions/${id}`);
  }, []);

  const handleRenamed = useCallback((id: string, name: string) => {
    setSessions((prev) =>
      prev?.map((s) => (s.id === id ? { ...s, name } : s)) ?? prev,
    );
  }, []);

  const isLoading = sessions === undefined;

  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        className="session-picker-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="session-picker-panel"
        data-testid="session-picker-toggle"
        aria-label={open ? 'Close sessions' : 'Open sessions'}
        title="Sessions"
      >
        <span className="session-picker-toggle-icon" aria-hidden="true">
          {/* Clock glyph; falls back to text if the font lacks it. */}
          ⏱
        </span>
        <span className="session-picker-toggle-label">Sessions</span>
      </button>
      {open && (
        <div
          className="session-picker-overlay"
          data-testid="session-picker-overlay"
          onClick={() => setOpen(false)}
        >
          <aside
            id="session-picker-panel"
            className="session-picker-panel"
            data-testid="session-picker-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Session history"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="session-picker-header">
              <h2 className="session-picker-title">Sessions</h2>
              <button
                ref={closeRef}
                type="button"
                className="session-picker-close"
                onClick={() => setOpen(false)}
                aria-label="Close sessions"
                data-testid="session-picker-close"
              >
                ×
              </button>
            </header>
            <div className="session-picker-body">
              {isLoading && (
                <p className="session-picker-empty">Loading…</p>
              )}
              {error && (
                <p className="session-picker-error err">
                  Failed to load sessions: {error}
                </p>
              )}
              {!isLoading && sessions.length === 0 && !error && (
                <p className="session-picker-empty">No sessions yet.</p>
              )}
              {!isLoading && sessions.length > 0 && (
                <ul
                  className="session-picker-list"
                  data-testid="session-picker-list"
                >
                  {sessions.map((s) => (
                    <SessionPickerRow
                      key={s.id}
                      session={s}
                      isCurrent={s.id === currentSessionId}
                      onSelect={handleSelect}
                      onRenameRequest={() => setRenameTarget(s)}
                    />
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      )}
      {/* Rename dialog renders OUTSIDE the picker drawer so closing the
          drawer mid-rename doesn't unmount the dialog. Keyed by id so a
          new target replaces the prior dialog instance cleanly. */}
      {renameTarget && (
        <RenameDialog
          key={renameTarget.id}
          sessionId={renameTarget.id}
          initialName={renameTarget.name}
          suggested={renameTarget.cwd}
          open
          onClose={() => setRenameTarget(undefined)}
          onRenamed={(name) => handleRenamed(renameTarget.id, name)}
        />
      )}
    </>
  );
}

function SessionPickerRow({
  session,
  isCurrent,
  onSelect,
  onRenameRequest,
}: {
  session: SessionSummary;
  isCurrent: boolean;
  onSelect: (id: string) => void;
  onRenameRequest: () => void;
}) {
  // VIB-135 round 1 review: released *native* sessions are non-restorable.
  // The GET /api/sessions/:id route only resolves the in-memory active
  // session, so a released native id 404s and the runtime hook's
  // stale-id fallthrough silently spawns a fresh unrelated session.
  // Until cold-restore from disk lands, render the row as disabled with
  // a tooltip explaining why.
  //
  // VIB-137 + VIB-141 — VK rows arrive with `status: 'released'` (they're
  // read-only) AND `source: 'vk'`. GET /api/sessions/:id now has a VK
  // fallback (PR #77) so a click resolves correctly. Treat VK rows as
  // selectable; keep the "released" styling so the user sees they're
  // archival.
  const isReleased = session.status === 'released';
  const isVk = session.source === 'vk';
  const isReadOnlyNative = isReleased && !isVk;
  const classes = [
    'session-picker-item',
    isCurrent ? 'is-current' : '',
    isReleased ? 'is-released' : '',
    isVk ? 'is-vk' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <li
      className={classes}
      data-testid="session-picker-item"
      data-session-id={session.id}
      data-current={isCurrent ? 'true' : undefined}
      data-released={isReleased ? 'true' : undefined}
    >
      <button
        type="button"
        className="session-picker-item-btn"
        // Round-2 review: native `disabled` blocks browser hover/focus
        // events on most engines, so the `title` tooltip never appears
        // and users see only a dimmed row with no explanation. Switch
        // to `aria-disabled` + guarded `onClick` instead — the button
        // stays focusable (so screen readers announce "disabled" + the
        // title text via the standard a11y mapping), the tooltip works
        // on hover/focus, and the click guard still hard-prevents
        // navigation. Pressing Enter/Space on a `<button type="button">`
        // with no `onClick` is a no-op, so no extra key handler is
        // required to block keyboard activation.
        onClick={isReadOnlyNative ? undefined : () => onSelect(session.id)}
        aria-disabled={isReadOnlyNative ? 'true' : undefined}
        title={
          isReadOnlyNative
            ? 'Session has been released; full history view coming in a follow-up.'
            : isVk
              ? 'VK session — read-only history view.'
              : undefined
        }
      >
        {/* VIB-149 — if the session has been renamed, show the name as
            the primary label and the cwd as a secondary line; otherwise
            the cwd takes the primary slot to preserve the pre-VIB-149
            layout for unrenamed sessions.
            VIB-185 — VK rows now always carry a resolved title in
            `name` (from SQLite / JSONL / id-prefix cascade), so the
            renamed-or-not split collapses for VK: render `name` as
            primary and "VK · <cwd>" (or just "VK") as the secondary
            badge. The cwd for VK rows is the worktree slug from
            `sessions.agent_working_dir`, not an absolute path. */}
        {session.name ? (
          <span className="session-picker-item-primary">
            <span
              className="session-picker-item-name"
              data-testid="session-picker-item-name"
            >
              {session.name}
            </span>
            <span
              className="session-picker-item-cwd-secondary"
              title={session.cwd || undefined}
            >
              {session.source === 'vk'
                ? session.cwd
                  ? `VK · ${session.cwd}`
                  : 'VK'
                : session.cwd}
            </span>
          </span>
        ) : (
          <span
            className="session-picker-item-cwd"
            data-testid="session-picker-item-cwd"
            title={session.cwd}
          >
            {session.cwd}
          </span>
        )}
        <span className="session-picker-item-meta">
          <span
            className={`session-picker-item-status status-${session.status}`}
            aria-label={`status: ${session.status}`}
          >
            {session.status}
          </span>
          <span className="session-picker-item-time">
            {formatRelativeTime(session.last_active_at)}
          </span>
        </span>
      </button>
      {/* Rename pencil — sibling to the navigation button so a click on
          it doesn't trip the row's selection handler. Disabled on
          released sessions: the PATCH endpoint accepts those, but the
          UX preference is to not invite renames on read-only history
          rows until a follow-up lands a richer history view. */}
      <button
        type="button"
        className="session-picker-item-rename"
        onClick={onRenameRequest}
        aria-label={`Rename ${session.name ?? session.cwd}`}
        data-testid="session-picker-item-rename"
        disabled={isReleased}
        title={
          isReleased
            ? 'Cannot rename a released session yet.'
            : 'Rename session'
        }
      >
        ✎
      </button>
    </li>
  );
}
