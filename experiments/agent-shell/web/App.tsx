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
import type { ThreadMessage } from './runtime/types.ts';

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

  // VIB-117: show a "thinking" indicator while a turn is in flight AND
  // the assistant hasn't started producing parts yet. Once the first
  // text/thinking/tool-call part lands the streaming content itself is
  // the activity signal, so the indicator hides to avoid double-noise.
  const showThinking =
    state.isRunning && !assistantHasStartedStreaming(state.messages);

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

// True once the most-recent assistant message (i.e., the running one) has
// at least one rendered part — text, thinking, or tool-call. Looks at the
// tail because a turn always grows from the end; an earlier completed
// assistant message in the thread would not satisfy "this turn started".
function assistantHasStartedStreaming(messages: ThreadMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'user') return false;
    if (m.role === 'assistant') return m.parts.length > 0;
  }
  return false;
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
