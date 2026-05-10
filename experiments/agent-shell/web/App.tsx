// App shell: header + <MessageList/> + <Composer/>. The whole shell is
// remounted on "New session" by bumping a key on <AppShell/>; the runtime
// hook re-creates a backend session on mount.

import {
  useCallback,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  AssistantRuntimeProvider,
  useAgentShellRuntime,
} from './runtime/useAgentShellRuntime.ts';
import { MessageList } from './components/MessageList';
import { Composer } from './components/Composer';
import { SessionPicker } from './components/SessionPicker';

export function App() {
  const [sessionVersion, setSessionVersion] = useState(0);
  const newSession = useCallback(() => {
    setSessionVersion((v) => v + 1);
  }, []);
  return <AppShell key={sessionVersion} onNewSession={newSession} />;
}

function AppShell({ onNewSession }: { onNewSession: () => void }) {
  const {
    runtime,
    sessionId,
    state,
    sseError,
    cwdMissing,
    cwd,
    activeSessionCwd,
    setCwd,
  } = useAgentShellRuntime();

  // "New session" path: best-effort DELETE the current session so the
  // server-side single-slot is freed before remount; the parent's key bump
  // then drops this subtree and the fresh hook auto-POSTs a new session.
  // POST /api/sessions/:id/cancel only stops the in-flight run — it leaves
  // the slot occupied, so a follow-up POST /api/sessions would 409 and the
  // hook would adopt the same id (no recovery). DELETE is the correct path.
  //
  // VIB-118 — clear the URL path BEFORE remount so the fresh mount's URL
  // probe returns undefined (otherwise the just-deleted id would 404 on
  // restore and the create-effect would still run, but with a transient
  // sseError flash on the 404 path). `replaceState` keeps the back button
  // sane; we preserve `?cwd=` so the cwd-resolution chain still applies.
  const handleNewSession = useCallback(async () => {
    if (sessionId) {
      try {
        await fetch(`/api/sessions/${sessionId}`, { method: 'DELETE' });
      } catch {
        /* best-effort; remount proceeds regardless */
      }
    }
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      try {
        const target = `/${window.location.search}${window.location.hash}`;
        window.history.replaceState(null, '', target);
      } catch {
        /* ignore — best-effort URL cleanup */
      }
    }
    onNewSession();
  }, [sessionId, onNewSession]);

  const error = sseError ?? state.lastError;

  // VIB-117 + VIB-130: show a "thinking" indicator while a turn is in
  // flight AND the current run has not yet produced any assistant content
  // (text, thinking, or tool call). The reducer flips
  // `currentRunHasContent` on the FIRST assistant content event of the
  // current run and resets it on every real `RunStarted`, so this works
  // correctly across multi-turn conversations — turn 2's indicator does
  // not get suppressed by turn 1's leftover assistant message at the
  // tail of `state.messages` (the original VIB-117 predicate had that
  // bug; see VIB-130).
  const showThinking = state.isRunning && !state.currentRunHasContent;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <main className="shell">
        <header className="shell-header">
          <h1 className="shell-title">agent-shell</h1>
          <div className="shell-session">
            session: <code>{sessionId ?? '(creating…)'}</code>
            {state.isRunning && <span className="shell-running">running</span>}
          </div>
          <SessionPicker currentSessionId={sessionId} />
        </header>
        <CwdBanner
          cwd={cwd}
          activeSessionCwd={activeSessionCwd}
          cwdMissing={cwdMissing}
          onSubmit={setCwd}
          error={sseError}
        />

        <MessageList />
        <ThinkingIndicator visible={showThinking} />
        <Composer
          isRunning={state.isRunning}
          sessionReady={!!sessionId}
          cwdMissing={cwdMissing}
          error={error}
          onNewSession={handleNewSession}
        />
      </main>
    </AssistantRuntimeProvider>
  );
}

// Inline activity indicator rendered between the message list and the
// composer. Kept as a small status row (not a chat bubble) so it doesn't
// duplicate assistant-ui's `__optimistic__` placeholder bubble (per the
// VIB-105 carry-forward note in the dispatch). Dots animate via CSS;
// `aria-live="polite"` lets screen readers announce the state once.
function ThinkingIndicator({ visible }: { visible: boolean }) {
  return (
    <div
      className={`thinking-indicator${visible ? ' visible' : ''}`}
      data-testid="thinking-indicator"
      data-visible={visible}
      aria-live="polite"
      aria-hidden={!visible}
    >
      {visible && (
        <>
          <span className="thinking-indicator-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="thinking-indicator-label">Agent is thinking…</span>
        </>
      )}
    </div>
  );
}

// Always-rendered banner. Two modes:
//   1. Compact (default when `cwd` is set): shows the current cwd as a
//      one-row summary with a Change button that switches to edit mode.
//      This satisfies VIB-131 — returning users (with localStorage / env /
//      URL cwd) can SEE and CHANGE the cwd. Pre-VIB-131 the banner only
//      rendered when `cwdMissing` was true, so once a cwd was resolved
//      there was no UI affordance to change it short of clearing
//      localStorage by hand.
//   2. Edit (default when `cwdMissing`, or after Change is clicked):
//      shows the input + "Use this cwd" button. Submit persists via
//      `setCwd` (writes localStorage, updates resolved cwd state).
//
// When the user changes the cwd while a session already exists, the new
// value is saved but does NOT restart the session — the running session
// is bound to the old cwd. The hint in edit mode tells the user to click
// "New session" to apply, mirroring the existing session-create wiring.
//
// Edit mode auto-engages when `cwdMissing` flips true mid-session (e.g.
// the server rejects a cwd with HTTP 400 and the hook clears it). This
// means a returning user whose stored cwd is now invalid sees the input
// without having to click anything.
function CwdBanner({
  cwd,
  activeSessionCwd,
  cwdMissing,
  onSubmit,
  error,
}: {
  cwd: string | undefined;
  activeSessionCwd: string | undefined;
  cwdMissing: boolean;
  onSubmit: (cwd: string) => void;
  error: string | undefined;
}) {
  // `userOpenedEdit` tracks whether the user explicitly asked to edit
  // (Change clicked). Effective edit mode is derived: cwdMissing OR
  // userOpenedEdit. Deriving — rather than syncing via useEffect — keeps
  // the banner in lockstep with the hook's `cwdMissing` flag without
  // tripping `react-hooks/set-state-in-effect` (the project enforces
  // this rule strictly; see useAgentShellRuntime's restorePhase init).
  const [userOpenedEdit, setUserOpenedEdit] = useState(false);
  const editing = cwdMissing || userOpenedEdit;
  // Pre-fill the input with the current value when entering edit mode so
  // "Change" is a tweak, not a fresh start.
  const [value, setValue] = useState(cwd ?? '');

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    // Leave the input populated so a server-side rejection (which flips
    // cwdMissing back to true in the hook) shows the user what they last
    // tried. When the cwd was already set (changing, not setting initial),
    // close the user-opened edit state so the banner collapses back to
    // compact mode. The compact branch will display `activeSessionCwd`
    // (unchanged by Save — the running session is still bound to it)
    // alongside a pending-cwd hint pointing at the saved value, so the
    // semantics stay honest after the collapse: the row reads as the
    // active session's cwd plus an explicit "next: <saved>" badge. If
    // the server rejects, cwdMissing flips true and the derived
    // `editing` stays true regardless of userOpenedEdit, so the input
    // re-appears without any further wiring on this side.
    if (!cwdMissing) {
      setUserOpenedEdit(false);
    }
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };

  // Compact mode — current cwd + Change button. Only rendered when a cwd
  // is resolved AND the derived `editing` is false (i.e. cwd not missing
  // AND user hasn't clicked Change).
  //
  // VIB-131 review fix: the displayed value is the *active* session cwd
  // (what the running session was created/restored with), NOT the saved
  // value in the resolution chain. They diverge when the user clicks
  // Save in change-mode — `cwd` immediately reflects the new saved
  // value but the running session is still bound to the old cwd until
  // "New session" remounts. Pre-fix the compact label silently lied
  // about which cwd was active; we now show the truth + an explicit
  // pending hint when a saved-but-not-yet-applied value exists.
  //
  // Fallback: if no session has been created yet (transient mount
  // window), display the resolved `cwd` — that's the value the
  // upcoming POST will use, so it's accurate for that brief window.
  const displayCwd = activeSessionCwd ?? cwd;
  const pendingCwd =
    activeSessionCwd && cwd && cwd !== activeSessionCwd ? cwd : undefined;
  if (!editing && displayCwd) {
    return (
      <div
        className="cwd-banner cwd-banner-compact"
        data-testid="cwd-banner"
        data-mode="compact"
      >
        <span className="cwd-banner-label">cwd:</span>
        <code
          className="cwd-banner-value"
          data-testid="cwd-banner-current"
        >
          {displayCwd}
        </code>
        <button
          type="button"
          className="cwd-banner-change-btn"
          onClick={() => {
            // Pre-fill the input with the *saved* cwd (which equals the
            // active session cwd in steady state, or the just-saved
            // pending value if one exists) so a follow-up edit starts
            // from the user's last intent rather than reverting it.
            setValue(cwd ?? displayCwd);
            setUserOpenedEdit(true);
          }}
          data-testid="cwd-banner-change"
        >
          Change
        </button>
        {pendingCwd && (
          <span
            className="cwd-banner-pending"
            data-testid="cwd-banner-pending"
          >
            next: <code>{pendingCwd}</code> — click{' '}
            <strong>New session</strong> to apply
          </span>
        )}
      </div>
    );
  }

  // Edit mode — full input UI. Used for both "no cwd yet" (cwdMissing)
  // and "user clicked Change" (cwd set, editing toggled true) cases.
  const canCancel = !cwdMissing && !!cwd;
  return (
    <div
      className="cwd-banner"
      data-testid="cwd-banner"
      data-mode="edit"
    >
      <p className="cwd-banner-prompt">
        {cwdMissing
          ? 'Set a working directory to start a session:'
          : 'Change the working directory:'}
      </p>
      <div className="cwd-banner-row">
        <input
          className="cwd-banner-input"
          type="text"
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder="/absolute/path"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Working directory"
        />
        <button
          type="button"
          className="cwd-banner-btn"
          onClick={submit}
          disabled={!value.trim()}
        >
          {cwdMissing ? 'Use this cwd' : 'Save'}
        </button>
        {canCancel && (
          <button
            type="button"
            className="cwd-banner-cancel-btn"
            onClick={() => {
              setValue(cwd);
              setUserOpenedEdit(false);
            }}
            data-testid="cwd-banner-cancel"
          >
            Cancel
          </button>
        )}
      </div>
      {error && <p className="cwd-banner-error err">{error}</p>}
      <p className="cwd-banner-hint">
        {cwdMissing ? (
          <>
            Or pass <code>?cwd=/absolute/path</code> in the URL, or set{' '}
            <code>VITE_AGENT_SHELL_CWD</code> before <code>bun run dev</code>
            . The value is saved in <code>localStorage</code> for next
            time.
          </>
        ) : (
          <>
            Saved values apply on the next session. Click{' '}
            <strong>New session</strong> below to use the updated cwd.
          </>
        )}
      </p>
    </div>
  );
}
