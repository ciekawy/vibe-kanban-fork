// T5 App shell: header strip + <MessageList/> + composer placeholder.
// T6 (VIB-104) replaces the placeholder with the real composer.
//
// A "Send 'hi'" debug button is retained so T5 can be exercised in a
// browser without T6 — once T6 lands, the button moves out of the shell.

import { useAssistantRuntime } from '@assistant-ui/react';
import {
  AssistantRuntimeProvider,
  useAgentShellRuntime,
} from './runtime/useAgentShellRuntime.ts';
import { MessageList } from './components/MessageList';

export function App() {
  const { runtime, sessionId, state, sseError } = useAgentShellRuntime();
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
        {(sseError || state.lastError) && (
          <div className="shell-banner">
            {state.lastError && <div className="err">RunError: {state.lastError}</div>}
            {sseError && <div className="err">SSE: {sseError}</div>}
          </div>
        )}
        <MessageList />
        <ComposerPlaceholder sessionId={sessionId} />
      </main>
    </AssistantRuntimeProvider>
  );
}

function ComposerPlaceholder({ sessionId }: { sessionId: string | undefined }) {
  // T6 replaces this with the real composer. For now: a debug send button
  // so T5 can be smoke-tested independently.
  const runtime = useAssistantRuntime();
  const sendHi = () => {
    runtime.thread.append({
      role: 'user',
      content: [{ type: 'text', text: 'hi' }],
    });
  };
  return (
    <div className="composer composer-placeholder">
      <span>composer (T6)</span>
      <button type="button" onClick={sendHi} disabled={!sessionId}>
        debug: send "hi"
      </button>
    </div>
  );
}
