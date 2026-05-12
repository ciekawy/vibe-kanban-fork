// AG-UI event reducer — TD §6.3 amended per VIB-102 round-1 review.
//
// `applyAgUiEvent(state, event) → state` is a pure function. The hook owns
// the React state; the reducer owns the rules. All updates are immutable so
// React's reference-equality detection (assistant-ui's `messages` prop) sees
// changes correctly.
//
// **Assistant message shape** (TD §6.2 amendment to fold into VIB-107):
// instead of `{ text, thinking?, toolCalls, isComplete }` buckets, an
// assistant message carries `parts: AssistantPart[]` in source order and
// a per-message `status: MessageTerminalStatus`. This preserves the wire's
// interleaved text/tool/thinking ordering (which the backend emitter takes
// care to preserve — see `server/agui.ts`) and lets T5/T6 render
// running/complete/cancelled/errored bubbles via assistant-ui's built-in
// `MessageStatus`.
//
// **Reducer rules:**
//
// 1. `RunStarted{runId:'session-init'}` → record `currentRunId`,
//    DO NOT flip `isRunning`. Clear nothing else (a stale `lastError`
//    banner stays visible). This is the SSE replay seed every new
//    connection emits (TD §3.2 + STORY-01 Scenario 4); without the
//    carve-out the composer would land stuck on every page load.
// 2. `RunStarted` (real `turn-*` runId) → set `isRunning = true`,
//    record `currentRunId`, clear stale `lastError`.
// 3. `RunFinished{success}`  → set last-running assistant message's
//    `status = { type: 'complete', reason: 'stop' }`; clear `isRunning`
//    + `currentRunId`.
// 4. `RunFinished{cancelled}`→ set last-running assistant message's
//    `status = { type: 'incomplete', reason: 'cancelled' }`; clear
//    `isRunning` + `currentRunId`.
// 5. `RunError`              → set last-running assistant message's
//    `status = { type: 'incomplete', reason: 'error', error: msg }`;
//    set top-level `lastError`; clear `isRunning` + `currentRunId`.
// 6. `TextMessageStart`      → push (or upsert by id) a user/assistant
//    message. Idempotent — duplicate Start events for the same id are a
//    no-op (handles SSE replay).
// 7. `TextMessageContent`    → for user messages, append `delta` to the
//    bare `text` field. For assistant messages, append `delta` to the
//    LAST text part (creating one if the last part isn't text).
// 8. `TextMessageEnd`        → no-op. (Rule C — close is idempotent and
//    the turn-finished signal is `RunFinished`.)
// 9. `ToolCallStart`         → push a fresh `tool-call` part onto the
//    parent assistant message. If parent is missing, lazy-create an
//    empty assistant message keyed by `parentMessageId` (defensive — TD
//    §6.3 + T4 spec implementation step 2).
// 10. `ToolCallArgs`         → append `delta` to the matching tool's
//     `argsJson`.
// 11. `ToolCallEnd`          → no-op. (Args are already accumulated; the
//     close marks "no more deltas" but doesn't change renderable state.)
// 12. `ToolCallResult`       → set `result` on the matching tool part.
// 13. `Custom { name }`      → dispatch on `name`:
//     • `'thinking'` (Rule A) — append delta to the LAST thinking part
//       of the assistant message identified by `value.messageId`,
//       creating a new thinking part if the last part isn't thinking.
//       Lazy-create an empty assistant message if missing.
//     • `'run_cancelled'` — no state change. The following
//       `RunFinished{cancelled}` is what does the work.
//     • `'backend_reloaded'` (or anything else) — no state change in
//       v0.1 (T5/T6 may surface a banner).

import type {
  AgUiEvent,
  AssistantMessage,
  AssistantPart,
  ContextUsageInfo,
  RuntimeState,
  TextPart,
  ThinkingPart,
  ThreadMessage,
  ToolCallPart,
} from './types.ts';

export { initialState } from './types.ts';
import { initialState as initialStateValue } from './types.ts';

// Internal reducer actions that are NOT AG-UI events.
//
// `__clearLastError` — drops a stale RunError banner after a timeout.
//
// `__resetForReplay` (VIB-129) — wipes reducer state to `initialState`
// before consuming a full-history replay from the SSE channel. Required
// because:
//   • `TextMessageContent` and `ToolCallStart`/`Args` are NOT idempotent
//     (Rules 7 + 9 + 10 append/mutate). Re-applying a full historical
//     replay over an already-populated reducer would duplicate text and
//     tool calls.
//   • The hook dispatches this at the START of each SSE-effect run so
//     a fresh `?replay=true` connect always starts from a clean slate,
//     and StrictMode dev double-mount converges on the second effect's
//     replay rather than concatenating both.
//
// Kept as separate sentinel types so `applyAgUiEvent` retains a pure-
// functional, single-source-of-truth shape — no escape hatches into
// React state for fields that belong on the reducer state.
export type ReducerAction =
  | AgUiEvent
  | { type: '__clearLastError' }
  | { type: '__resetForReplay' };

export function applyAgUiEvent(
  state: RuntimeState,
  event: ReducerAction,
): RuntimeState {
  if (event.type === '__resetForReplay') {
    return initialStateValue;
  }
  if (event.type === '__clearLastError') {
    if (state.lastError === undefined) return state;
    return { ...state, lastError: undefined };
  }
  switch (event.type) {
    case 'RunStarted': {
      // Backend emits a synthetic `RunStarted { runId: 'session-init' }`
      // as the FIRST replay event on every new SSE connection
      // (`server/routes.ts`). It is NOT a real turn start.
      const isSessionInit = event.runId === 'session-init';
      return {
        ...state,
        isRunning: isSessionInit ? state.isRunning : true,
        currentRunId: event.runId,
        // VIB-130 — re-arm the activity-indicator visibility flag on every
        // real turn start. Session-init is a no-op so a stale flag from
        // before reconnect is preserved (matching the isRunning carve-out).
        currentRunHasContent: isSessionInit ? state.currentRunHasContent : false,
        lastError: isSessionInit ? state.lastError : undefined,
      };
    }

    case 'RunFinished': {
      const reason = event.outcome.type;
      const newStatus =
        reason === 'cancelled'
          ? ({ type: 'incomplete', reason: 'cancelled' } as const)
          : ({ type: 'complete', reason: 'stop' } as const);
      const messages = setLastRunningAssistantStatus(state.messages, newStatus);
      return {
        ...state,
        messages,
        isRunning: false,
        currentRunId: undefined,
      };
    }

    case 'RunError': {
      const messages = setLastRunningAssistantStatus(state.messages, {
        type: 'incomplete',
        reason: 'error',
        error: event.message,
      });
      return {
        ...state,
        messages,
        isRunning: false,
        currentRunId: undefined,
        lastError: event.message,
      };
    }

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
              parts: [],
              status: { type: 'running' },
            };
      return { ...state, messages: [...state.messages, next] };
    }

    case 'TextMessageContent': {
      const idx = state.messages.findIndex((m) => m.id === event.messageId);
      if (idx < 0) return state;
      const msg = state.messages[idx];
      if (msg === undefined) return state;
      if (msg.role === 'user') {
        // The user-echo TextMessageContent is part of the run's wire
        // protocol but is NOT assistant output — keep
        // `currentRunHasContent` unchanged so the indicator stays on
        // until the agent actually starts producing.
        const updated: ThreadMessage = {
          ...msg,
          text: msg.text + event.delta,
        };
        return { ...state, messages: replaceAt(state.messages, idx, updated) };
      }
      const parts = appendOrExtendTextPart(msg.parts, event.delta);
      const updated: AssistantMessage = { ...msg, parts };
      return {
        ...state,
        messages: replaceAt(state.messages, idx, updated),
        // VIB-130 — first assistant text delta of the current run flips
        // the indicator off; subsequent deltas are no-ops on this flag.
        currentRunHasContent: true,
      };
    }

    case 'TextMessageEnd':
      // Rule C — TextMessageEnd is idempotent close; status flips on
      // RunFinished / RunError.
      return state;

    case 'ToolCallStart': {
      const { messages, idx } = ensureAssistantMessage(
        state.messages,
        event.parentMessageId,
      );
      const msg = messages[idx];
      if (msg === undefined || msg.role !== 'assistant') return state;
      const tool: ToolCallPart = {
        type: 'tool-call',
        toolCallId: event.toolCallId,
        toolCallName: event.toolCallName,
        argsJson: '',
      };
      const updated: AssistantMessage = {
        ...msg,
        parts: [...msg.parts, tool],
      };
      return {
        ...state,
        messages: replaceAt(messages, idx, updated),
        // VIB-130 — a tool call is also "the agent has started", so the
        // indicator hides even if no text has streamed yet.
        currentRunHasContent: true,
      };
    }

    case 'ToolCallArgs': {
      const located = findToolCall(state.messages, event.toolCallId);
      if (!located) return state;
      const { messageIdx, partIdx } = located;
      const msg = state.messages[messageIdx];
      if (msg === undefined || msg.role !== 'assistant') return state;
      const tool = msg.parts[partIdx];
      if (tool === undefined || tool.type !== 'tool-call') return state;
      const parts = msg.parts.slice();
      parts[partIdx] = { ...tool, argsJson: tool.argsJson + event.delta };
      const updated: AssistantMessage = { ...msg, parts };
      return {
        ...state,
        messages: replaceAt(state.messages, messageIdx, updated),
      };
    }

    case 'ToolCallEnd':
      // No reducer state change — args are already accumulated.
      return state;

    case 'ToolCallResult': {
      const located = findToolCall(state.messages, event.toolCallId);
      if (!located) return state;
      const { messageIdx, partIdx } = located;
      const msg = state.messages[messageIdx];
      if (msg === undefined || msg.role !== 'assistant') return state;
      const tool = msg.parts[partIdx];
      if (tool === undefined || tool.type !== 'tool-call') return state;
      const parts = msg.parts.slice();
      parts[partIdx] = { ...tool, result: event.content };
      const updated: AssistantMessage = { ...msg, parts };
      return {
        ...state,
        messages: replaceAt(state.messages, messageIdx, updated),
      };
    }

    case 'Custom':
      return applyCustomEvent(state, event.name, event.value);

    case 'MidTurnPending': {
      // Idempotent upsert by `pendingId` so SSE replay doesn't duplicate.
      // The wire is authoritative — we trust the server's FIFO order
      // and only append when the id is genuinely new.
      if (state.pendingMessages.some((p) => p.id === event.pendingId)) {
        return state;
      }
      return {
        ...state,
        pendingMessages: [
          ...state.pendingMessages,
          { id: event.pendingId, text: event.text, ts: event.ts },
        ],
      };
    }

    case 'MidTurnCanceled': {
      // Idempotent — removing an already-absent id is a no-op.
      const next = state.pendingMessages.filter(
        (p) => p.id !== event.pendingId,
      );
      if (next.length === state.pendingMessages.length) return state;
      return { ...state, pendingMessages: next };
    }

    case 'MidTurnDelivered': {
      // Remove all drained entries. The wire is authoritative — we
      // don't second-guess which ids were drained; we trust the
      // server's `pendingIds` list. Surviving entries (none in v0.1's
      // single-boundary-drain model, but defensive for future
      // tool-call-boundary draining) stay in the buffer.
      const drained = new Set(event.pendingIds);
      const next = state.pendingMessages.filter((p) => !drained.has(p.id));
      if (next.length === state.pendingMessages.length) return state;
      return { ...state, pendingMessages: next };
    }

    default:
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
    // Lazy-create assistant message if missing — defensive against any
    // ordering bug in the emitter.
    const { messages, idx } = ensureAssistantMessage(state.messages, messageId);
    const msg = messages[idx];
    if (msg === undefined || msg.role !== 'assistant') return state;
    const parts = appendOrExtendThinkingPart(msg.parts, delta);
    const updated: AssistantMessage = { ...msg, parts };
    return {
      ...state,
      messages: replaceAt(messages, idx, updated),
      // VIB-130 — thinking deltas count as "agent has started"; the
      // indicator hides as soon as any content type begins streaming.
      currentRunHasContent: true,
    };
  }
  if (name === 'context_usage') {
    // VIB-149 — informational gauge update. Shape-check defensively;
    // bad payloads no-op rather than corrupt state.
    const info = parseContextUsage(value);
    if (!info) return state;
    return { ...state, contextUsage: info };
  }
  // 'run_cancelled' — RunFinished{cancelled} follows and does the work.
  // 'backend_reloaded' — display banner is T5/T6's job; reducer ignores.
  return state;
}

function parseContextUsage(value: unknown): ContextUsageInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as {
    total_tokens?: unknown;
    model_context_window?: unknown;
    breakdown?: unknown;
  };
  const total = typeof v.total_tokens === 'number' ? v.total_tokens : undefined;
  const window =
    typeof v.model_context_window === 'number'
      ? v.model_context_window
      : undefined;
  if (total === undefined || window === undefined || window <= 0) return undefined;
  const info: ContextUsageInfo = {
    total_tokens: total,
    model_context_window: window,
  };
  if (v.breakdown && typeof v.breakdown === 'object') {
    info.breakdown = sanitizeBreakdown(v.breakdown);
  }
  return info;
}

// VIB-149 round-1 review (OpenCode) — defensively validate each breakdown
// field instead of `as` casting the whole object. A malformed payload
// (e.g. `messages: "1234"` from a future / misbehaving sender) would
// otherwise reach `BreakdownRow` and `formatTokens(value)` would receive
// a non-number. `numberOrNull` enforces `number | null` per the
// `ContextUsageBreakdown` contract; unknown extra fields are dropped.
function sanitizeBreakdown(
  raw: object,
): ContextUsageInfo['breakdown'] {
  const r = raw as Record<string, unknown>;
  const numberOrNull = (x: unknown): number | null =>
    typeof x === 'number' && Number.isFinite(x) ? x : null;
  const out: NonNullable<ContextUsageInfo['breakdown']> = {
    system: numberOrNull(r.system),
    messages: numberOrNull(r.messages),
    tools: numberOrNull(r.tools),
    files: numberOrNull(r.files),
    cache_read: numberOrNull(r.cache_read),
    cache_creation: numberOrNull(r.cache_creation),
  };
  if ('reasoning' in r) {
    out.reasoning = numberOrNull(r.reasoning);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers.

// Append a delta onto the LAST text part of an ordered parts array,
// creating a new text part if the last part isn't text. The "extend
// last consecutive same-kind part" rule preserves wire ordering across
// interleaved content (e.g. text → tool → text produces 3 parts; text →
// text within the same content block produces 1).
function appendOrExtendTextPart(
  parts: AssistantPart[],
  delta: string,
): AssistantPart[] {
  if (delta.length === 0) return parts;
  const last = parts[parts.length - 1];
  if (last && last.type === 'text') {
    const out = parts.slice();
    const updated: TextPart = { type: 'text', text: last.text + delta };
    out[parts.length - 1] = updated;
    return out;
  }
  return [...parts, { type: 'text', text: delta }];
}

function appendOrExtendThinkingPart(
  parts: AssistantPart[],
  delta: string,
): AssistantPart[] {
  if (delta.length === 0) return parts;
  const last = parts[parts.length - 1];
  if (last && last.type === 'thinking') {
    const out = parts.slice();
    const updated: ThinkingPart = {
      type: 'thinking',
      thinking: last.thinking + delta,
    };
    out[parts.length - 1] = updated;
    return out;
  }
  return [...parts, { type: 'thinking', thinking: delta }];
}

// Mark the most-recent still-running assistant message with the given
// terminal status. No-op if no running assistant message exists (e.g.
// `RunFinished` on a thread with only a user message — rare but defensive).
function setLastRunningAssistantStatus(
  messages: ThreadMessage[],
  status: AssistantMessage['status'],
): ThreadMessage[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m && m.role === 'assistant' && m.status.type === 'running') {
      const updated: AssistantMessage = { ...m, status };
      return replaceAt(messages, i, updated);
    }
  }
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
    parts: [],
    status: { type: 'running' },
  };
  return { messages: [...messages, created], idx: messages.length };
}

function findToolCall(
  messages: ThreadMessage[],
  toolCallId: string,
): { messageIdx: number; partIdx: number } | undefined {
  // Newest-first search — tool calls almost always reference the in-flight
  // assistant message at the tail of the list.
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    const pi = m.parts.findIndex(
      (p) => p.type === 'tool-call' && p.toolCallId === toolCallId,
    );
    if (pi >= 0) return { messageIdx: i, partIdx: pi };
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
