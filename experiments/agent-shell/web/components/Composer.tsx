// Composer — controlled textarea + Send/Stop button, status line, and a
// "New session" escape hatch. Wires user input via assistant-ui's
// runtime.thread.append() (T4's onNew POSTs to /messages); Stop calls
// runtime.thread.cancelRun() (which routes through T4's onCancel →
// POST /api/sessions/:id/cancel). T6 (VIB-104).

import { useCallback, useState, type KeyboardEvent } from 'react';
import { useAssistantRuntime } from '@assistant-ui/react';

interface ComposerProps {
  isRunning: boolean;
  sessionReady: boolean;
  error: string | undefined;
  onNewSession: () => void;
}

export function Composer({
  isRunning,
  sessionReady,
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
    : isRunning ? 'Running…' : sessionReady ? 'Ready' : 'Connecting…';

  return (
    <div className="composer">
      <div className="composer-status">
        <span className={error ? 'err' : ''}>{status}</span>
        <button type="button" className="composer-new" onClick={onNewSession}>
          New session
        </button>
      </div>
      <div className="composer-row">
        <textarea
          className="composer-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Type a message — ⌘/Ctrl+Enter to send"
          rows={3}
        />
        {isRunning ? (
          <button type="button" className="composer-btn stop" onClick={stop}>
            Stop
          </button>
        ) : (
          <button
            type="button"
            className="composer-btn"
            onClick={send}
            disabled={!sessionReady || !text.trim()}
          >
            Send
          </button>
        )}
      </div>
    </div>
  );
}
