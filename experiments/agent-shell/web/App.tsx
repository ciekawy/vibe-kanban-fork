// T4 placeholder App. Wires `useAgentShellRuntime` into
// `<AssistantRuntimeProvider>` and renders a debug view that satisfies T4
// acceptance criteria #3 and #4:
//   • Logs `state.messages` to DevTools as SSE events arrive.
//   • Exposes a "Send 'hi'" button that triggers `runtime.thread.append`
//     so a turn can be observed end-to-end.
//
// T5 will replace `<DebugView/>` with a real `<Thread/>`. T6 will add the
// composer.

import { useEffect } from 'react';
import { useAssistantRuntime } from '@assistant-ui/react';
import {
  AssistantRuntimeProvider,
  useAgentShellRuntime,
} from './runtime/useAgentShellRuntime.ts';
import type { RuntimeState } from './runtime/types.ts';

export function App() {
  const { runtime, sessionId, state, sseError } = useAgentShellRuntime();
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <DebugView sessionId={sessionId} state={state} sseError={sseError} />
    </AssistantRuntimeProvider>
  );
}

interface DebugViewProps {
  sessionId: string | undefined;
  state: RuntimeState;
  sseError: string | undefined;
}

function DebugView({ sessionId, state, sseError }: DebugViewProps) {
  const runtime = useAssistantRuntime();

  // T4 acceptance #3 — log state.messages so DevTools shows the reducer
  // updating as events arrive. T5 replaces this with rendered messages.
  useEffect(() => {
    console.log('[agent-shell] state.messages', state.messages);
  }, [state.messages]);

  const sendHi = () => {
    runtime.thread.append({
      role: 'user',
      content: [{ type: 'text', text: 'hi' }],
    });
  };

  return (
    <main className="shell">
      <h1>agent-shell — T4 runtime debug</h1>
      <p className="tag">
        T5 will replace this view with the real assistant-ui Thread.
      </p>
      <section className="card">
        <h2>Session</h2>
        <p>
          id: <code>{sessionId ?? '(creating…)'}</code>
        </p>
        <p>
          isRunning: <code>{String(state.isRunning)}</code>
        </p>
        {state.lastError && (
          <p className="err">RunError: {state.lastError}</p>
        )}
        {sseError && <p className="err">SSE: {sseError}</p>}
      </section>
      <section className="card">
        <h2>Debug</h2>
        <button type="button" onClick={sendHi} disabled={!sessionId}>
          Send "hi"
        </button>
        <p>
          Open DevTools → Console to see <code>state.messages</code> as
          events arrive.
        </p>
      </section>
      <section className="card">
        <h2>Messages ({state.messages.length})</h2>
        <pre style={{ maxHeight: 320, overflow: 'auto' }}>
          {JSON.stringify(state.messages, null, 2)}
        </pre>
      </section>
    </main>
  );
}
