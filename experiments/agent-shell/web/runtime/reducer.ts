// AG-UI event reducer — TD §6.3 with VIB-107 carry-forward amendments.
//
// `applyAgUiEvent(state, event) → state` is a pure function. The hook owns
// the React state; the reducer owns the rules. All updates are immutable so
// React's reference-equality detection (assistant-ui's `messages` prop) sees
// changes correctly.
//
// **Reducer rules (per dispatch prompt + TD §6.3):**
//
// 1. `RunStarted`        → set `isRunning = true`, record `currentRunId`,
//                          clear any stale `lastError`.
// 2. `RunFinished`       → mark MOST RECENT assistant message
//                          `isComplete = true`; clear `isRunning` +
//                          `currentRunId`. (Rule C — this is the only event
//                          that flips `isComplete`.)
// 3. `RunError`          → set `lastError`; clear `isRunning` +
//                          `currentRunId`. Do NOT mark assistant messages
//                          complete (the turn died mid-stream).
// 4. `TextMessageStart`  → push (or upsert by id) a user/assistant message.
//                          Idempotent — duplicate Start events for the same
//                          id are a no-op.
// 5. `TextMessageContent`→ append `delta` to the matching message's `text`.
//                          Drops silently if the host message is missing
//                          (defensive against out-of-order events on
//                          reconnect).
// 6. `TextMessageEnd`    → no-op. (Rule C — close is idempotent and the
//                          turn-finished signal is `RunFinished`.)
// 7. `ToolCallStart`     → push entry into the parent assistant message's
//                          `toolCalls`. If parent is missing, lazy-create
//                          an empty assistant message keyed by
//                          `parentMessageId` (defensive — TD §6.3 + T4
//                          spec implementation step 2).
// 8. `ToolCallArgs`      → append `delta` to the matching tool's
//                          `argsJson`.
// 9. `ToolCallEnd`       → no-op. (Args are already accumulated; the close
//                          marks "no more deltas" but doesn't change
//                          renderable state in the reducer's model.)
// 10. `ToolCallResult`   → set `result` on the matching tool entry.
// 11. `Custom`           → dispatch on `name`:
//                          • `'thinking'` (Rule A) — append delta to the
//                            assistant message identified by
//                            `value.messageId`. If missing, lazy-create
//                            an empty assistant message keyed by that id
//                            (handles the rare case where thinking arrives
//                            before any text/tool block, per T4 spec
//                            implementation step 2).
//                          • `'run_cancelled'` — no state change. The
//                            following `RunFinished{cancelled}` is what
//                            does the work.
//                          • `'backend_reloaded'` (or anything else) —
//                            no state change in v0.1.

import type {
  AgUiEvent,
  AssistantMessage,
  RuntimeState,
  ThreadMessage,
  ToolCallDisplay,
} from './types.ts';

export { initialState } from './types.ts';

// Internal reducer actions that are NOT AG-UI events. Currently only
// `__clearLastError`, used by the hook to drop a stale RunError banner
// after a timeout. Kept as a separate type so `applyAgUiEvent` retains a
// pure-functional, single-source-of-truth shape — no escape hatches into
// React state for fields that belong on the reducer state.
export type ReducerAction = AgUiEvent | { type: '__clearLastError' };

export function applyAgUiEvent(
  state: RuntimeState,
  event: ReducerAction,
): RuntimeState {
  if (event.type === '__clearLastError') {
    if (state.lastError === undefined) return state;
    return { ...state, lastError: undefined };
  }
  switch (event.type) {
    case 'RunStarted': {
      // Backend emits a synthetic `RunStarted { runId: 'session-init' }`
      // as the FIRST replay event on every new SSE connection (routes.ts
      // — TD §3.2 + STORY-01 Scenario 4). It is NOT a real turn start, so
      // we don't flip `isRunning` for it; we still record the threadId
      // implicitly via `currentRunId` for diagnostic only. Without this
      // carve-out the composer would land in a stale `running` state on
      // every page load.
      const isSessionInit = event.runId === 'session-init';
      return {
        ...state,
        isRunning: isSessionInit ? state.isRunning : true,
        currentRunId: event.runId,
        // Clear lastError on a real RunStarted so a successful retry
        // hides the banner. Don't clear on session-init replay — the
        // banner may have been showing the channel_lost RunError that's
        // about to follow.
        lastError: isSessionInit ? state.lastError : undefined,
      };
    }

    case 'RunFinished': {
      const messages = markLastAssistantComplete(state.messages);
      return {
        ...state,
        messages,
        isRunning: false,
        currentRunId: undefined,
      };
    }

    case 'RunError':
      return {
        ...state,
        isRunning: false,
        currentRunId: undefined,
        lastError: event.message,
      };

    case 'TextMessageStart': {
      // Idempotent: if a message with this id already exists, treat as
      // no-op (handles SSE reconnect replay).
      if (state.messages.some((m) => m.id === event.messageId)) return state;
      const next: ThreadMessage =
        event.role === 'user'
          ? { id: event.messageId, role: 'user', text: '' }
          : {
              id: event.messageId,
              role: 'assistant',
              text: '',
              toolCalls: [],
              isComplete: false,
            };
      return { ...state, messages: [...state.messages, next] };
    }

    case 'TextMessageContent': {
      const idx = state.messages.findIndex((m) => m.id === event.messageId);
      if (idx < 0) return state;
      const msg = state.messages[idx];
      if (msg === undefined) return state;
      const updated: ThreadMessage = { ...msg, text: msg.text + event.delta };
      return { ...state, messages: replaceAt(state.messages, idx, updated) };
    }

    case 'TextMessageEnd':
      // Rule C — TextMessageEnd is idempotent close; isComplete stays false
      // until RunFinished.
      return state;

    case 'ToolCallStart': {
      const { messages, idx } = ensureAssistantMessage(
        state.messages,
        event.parentMessageId,
      );
      const msg = messages[idx];
      if (msg === undefined || msg.role !== 'assistant') return state;
      const tool: ToolCallDisplay = {
        toolCallId: event.toolCallId,
        toolCallName: event.toolCallName,
        argsJson: '',
      };
      const updated: AssistantMessage = {
        ...msg,
        toolCalls: [...msg.toolCalls, tool],
      };
      return { ...state, messages: replaceAt(messages, idx, updated) };
    }

    case 'ToolCallArgs': {
      const located = findToolCall(state.messages, event.toolCallId);
      if (!located) return state;
      const { messageIdx, toolIdx } = located;
      const msg = state.messages[messageIdx];
      if (msg === undefined || msg.role !== 'assistant') return state;
      const tool = msg.toolCalls[toolIdx];
      if (tool === undefined) return state;
      const tools = msg.toolCalls.slice();
      tools[toolIdx] = { ...tool, argsJson: tool.argsJson + event.delta };
      const updated: AssistantMessage = { ...msg, toolCalls: tools };
      return {
        ...state,
        messages: replaceAt(state.messages, messageIdx, updated),
      };
    }

    case 'ToolCallEnd':
      // No reducer state change — args are already accumulated. T5 may use
      // ToolCallEnd to flip a per-tool "args complete" flag; out of T4 scope.
      return state;

    case 'ToolCallResult': {
      const located = findToolCall(state.messages, event.toolCallId);
      if (!located) return state;
      const { messageIdx, toolIdx } = located;
      const msg = state.messages[messageIdx];
      if (msg === undefined || msg.role !== 'assistant') return state;
      const tool = msg.toolCalls[toolIdx];
      if (tool === undefined) return state;
      const tools = msg.toolCalls.slice();
      tools[toolIdx] = { ...tool, result: event.content };
      const updated: AssistantMessage = { ...msg, toolCalls: tools };
      return {
        ...state,
        messages: replaceAt(state.messages, messageIdx, updated),
      };
    }

    case 'Custom':
      return applyCustomEvent(state, event.name, event.value);

    default:
      // Exhaustiveness — TS will flag if a new event type is added to
      // AgUiEvent without a case here.
      return assertNever(event);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// `Custom` dispatch.

function applyCustomEvent(
  state: RuntimeState,
  name: string,
  value: unknown,
): RuntimeState {
  if (name === 'thinking') {
    const v = value as { messageId?: unknown; delta?: unknown } | undefined;
    const messageId =
      v && typeof v.messageId === 'string' ? v.messageId : undefined;
    const delta = v && typeof v.delta === 'string' ? v.delta : '';
    if (!messageId || delta.length === 0) return state;
    // Lazy-create assistant message if missing — T4 spec implementation
    // step 2: handles a thinking block arriving before any text/tool, OR
    // any other ordering bug in the emitter.
    //
    // T5 contract: T5 will render <ThinkingDetails> expanded while
    // `isComplete === false` and collapsed once `isComplete === true`. The
    // reducer doesn't need a separate flag for "streaming" — the bubble's
    // own `isComplete` is enough.
    const { messages, idx } = ensureAssistantMessage(state.messages, messageId);
    const msg = messages[idx];
    if (msg === undefined || msg.role !== 'assistant') return state;
    const updated: AssistantMessage = {
      ...msg,
      thinking: (msg.thinking ?? '') + delta,
    };
    return { ...state, messages: replaceAt(messages, idx, updated) };
  }
  // 'run_cancelled' — RunFinished{cancelled} follows and does the work.
  // 'backend_reloaded' — display banner is T5/T6's job; reducer ignores.
  return state;
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers.

function markLastAssistantComplete(
  messages: ThreadMessage[],
): ThreadMessage[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m && m.role === 'assistant' && !m.isComplete) {
      const updated: AssistantMessage = { ...m, isComplete: true };
      return replaceAt(messages, i, updated);
    }
  }
  // No open assistant message — RunFinished may arrive on a tool-only or
  // text-only run with no assistant bubble (rare; defensive).
  return messages;
}

function ensureAssistantMessage(
  messages: ThreadMessage[],
  id: string,
): { messages: ThreadMessage[]; idx: number } {
  const idx = messages.findIndex((m) => m.id === id);
  if (idx >= 0) return { messages, idx };
  const created: AssistantMessage = {
    id,
    role: 'assistant',
    text: '',
    toolCalls: [],
    isComplete: false,
  };
  return { messages: [...messages, created], idx: messages.length };
}

function findToolCall(
  messages: ThreadMessage[],
  toolCallId: string,
): { messageIdx: number; toolIdx: number } | undefined {
  // Search newest-first: tool calls almost always reference the in-flight
  // assistant message at the tail of the list.
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    const ti = m.toolCalls.findIndex((t) => t.toolCallId === toolCallId);
    if (ti >= 0) return { messageIdx: i, toolIdx: ti };
  }
  return undefined;
}

function replaceAt<T>(arr: T[], idx: number, value: T): T[] {
  const out = arr.slice();
  out[idx] = value;
  return out;
}

function assertNever(x: never): never {
  throw new Error(`unreachable AgUi event: ${JSON.stringify(x)}`);
}
