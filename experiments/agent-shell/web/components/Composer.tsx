// Composer — controlled textarea + Send/Stop button, status line, and a
// "New session" escape hatch. Wires user input via assistant-ui's
// runtime.thread.append() (T4's onNew POSTs to /messages); Stop calls
// runtime.thread.cancelRun() (which routes through T4's onCancel →
// POST /api/sessions/:id/cancel). T6 (VIB-104).
//
// VIB-117: while a turn is in flight (`isRunning`), Send remains visible
// but is disabled (clicks blocked + visually muted via the existing
// `:disabled` style + an inline spinner) and Stop renders alongside it as
// the user's escape hatch. Keeping Send visible-and-disabled makes the
// activity state unambiguous: the user sees "I can't send right now" rather
// than "the Send button vanished". Cmd/Ctrl+Enter is also blocked while
// running by the early-return in `send()`.
//
// VIB-122: Send is rendered as an icon button (↑ arrow) overlaid inside
// the textarea container at bottom-inline-end (bottom-right LTR / bottom-
// left RTL). The textarea wrap is `position: relative` and the textarea
// gets `padding-inline-end` so user text never runs under the icon. The
// `aria-label` ("Send message" / "Sending message") preserves the
// `getByRole('button', { name: 'Send' })` accessible-name match used by
// existing e2e specs; the `data-testid="composer-send"` selector is also
// preserved. Stop stays a sibling text button per the VIB-117 dual-
// visibility design (Send visible-and-disabled, Stop alongside it).

import { useCallback, useState, type KeyboardEvent } from 'react';
import { useAssistantRuntime } from '@assistant-ui/react';

interface ComposerProps {
  isRunning: boolean;
  sessionReady: boolean;
  cwdMissing: boolean;
  error: string | undefined;
  onNewSession: () => void;
}

export function Composer({
  isRunning,
  sessionReady,
  cwdMissing,
  error,
  onNewSession,
}: ComposerProps) {
  const runtime = useAssistantRuntime();
  const [text, setText] = useState('');

  const send = useCallback(() => {
    const trimmed = text.trim();
    if (!trimmed || !sessionReady || isRunning) return;
    runtime.thread.append({
      role: 'user',
      content: [{ type: 'text', text: trimmed }],
    });
    setText('');
  }, [runtime, text, sessionReady, isRunning]);

  const stop = useCallback(() => {
    runtime.thread.cancelRun();
  }, [runtime]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      send();
    }
  };

  const status = error
    ? `Error: ${error}`
    : isRunning
      ? 'Running…'
      : sessionReady
        ? 'Ready'
        : cwdMissing
          ? 'Set a working directory above to start a session.'
          : 'Connecting…';

  // VIB-111: when cwd is missing the disabled Send button gets a tooltip
  // pointing at the banner above it, so a hover reveals why nothing happens.
  // VIB-117: while a run is in flight the tooltip explains that Send is
  // gated until the agent finishes (or the user clicks Stop).
  const sendTitle = isRunning
    ? 'Agent is running — wait for it to finish or click Stop.'
    : cwdMissing
      ? 'Set a working directory in the banner above to enable sending.'
      : !text.trim()
        ? 'Type a message first.'
        : !sessionReady
          ? 'Waiting for a session to be created…'
          : undefined;

  return (
    <div className="composer">
      <div className="composer-status">
        <span className={error || cwdMissing ? 'err' : ''}>{status}</span>
        <button type="button" className="composer-new" onClick={onNewSession}>
          New session
        </button>
      </div>
      <div className="composer-row">
        <div className="composer-input-wrap">
          <textarea
            className="composer-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Type a message — ⌘/Ctrl+Enter to send"
            rows={3}
          />
          <button
            type="button"
            className="composer-send-icon"
            onClick={send}
            disabled={!sessionReady || !text.trim() || isRunning}
            title={sendTitle}
            aria-label={isRunning ? 'Sending message' : 'Send message'}
            aria-busy={isRunning ? true : undefined}
            data-testid="composer-send"
          >
            {isRunning ? (
              <span
                className="composer-btn-spinner"
                aria-hidden="true"
                data-testid="composer-send-spinner"
              >
                <span />
                <span />
                <span />
              </span>
            ) : (
              <span className="composer-send-arrow" aria-hidden="true">
                ↑
              </span>
            )}
          </button>
        </div>
        {isRunning && (
          <button type="button" className="composer-btn stop" onClick={stop}>
            Stop
          </button>
        )}
      </div>
    </div>
  );
}
