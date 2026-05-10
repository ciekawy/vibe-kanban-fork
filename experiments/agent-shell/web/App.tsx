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

export function App() {
  const [sessionVersion, setSessionVersion] = useState(0);
  const newSession = useCallback(() => {
    setSessionVersion((v) => v + 1);
  }, []);
  return <AppShell key={sessionVersion} onNewSession={newSession} />;
}

function AppShell({ onNewSession }: { onNewSession: () => void }) {
  const { runtime, sessionId, state, sseError, cwdMissing, setCwd } =
    useAgentShellRuntime();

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
        </header>
        {cwdMissing && <CwdBanner onSubmit={setCwd} error={sseError} />}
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

// Inline form rendered when no cwd is available from any source. Submit
// persists to localStorage via `setCwd` and re-runs the session-create
// effect on the next render.
function CwdBanner({
  onSubmit,
  error,
}: {
  onSubmit: (cwd: string) => void;
  error: string | undefined;
}) {
  const [value, setValue] = useState('');
  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    // Leave the input populated so a server-side rejection (cleared back to
    // cwdMissing in the hook) shows the user what they last tried.
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };
  return (
    <div className="cwd-banner" data-testid="cwd-banner">
      <p className="cwd-banner-prompt">
        Set a working directory to start a session:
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
          Use this cwd
        </button>
      </div>
      {error && <p className="cwd-banner-error err">{error}</p>}
      <p className="cwd-banner-hint">
        Or pass <code>?cwd=/absolute/path</code> in the URL, or set{' '}
        <code>VITE_AGENT_SHELL_CWD</code> before <code>bun run dev</code>.
        The value is saved in <code>localStorage</code> for next time.
      </p>
    </div>
  );
}
