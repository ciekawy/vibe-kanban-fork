// Frontend runtime state types — TD §6.2 amended per VIB-102 round-1 review.
//
// **Drift from TD §6.2 to fold into VIB-107**: the TD prescribes a bucket
// model `{ text, thinking?, toolCalls, isComplete }` for assistant messages.
// The backend emitter (`server/agui.ts`) explicitly preserves interleaved
// source order on the wire — its own comment says "interleaved text/tool
// ordering is a render-layer signal and must not be reshuffled into
// text-then-tool buckets." A bucket reducer state would discard that
// signal, so this implementation stores assistant content as an ordered
// `AssistantPart[]` instead. T5 reads parts in stored order; T6 composer
// needs the per-message terminal `status` to render error/cancelled bubbles.
//
// Carry-forward rules implemented here (per the dispatch prompt):
//   • Rule A — one host id per assistant turn. The assistant message's
//     `id` IS that host id; tool calls and thinking attach to it via that
//     id.
//   • Rule B — empty `TextMessage` envelopes are valid. Assistant messages
//     with zero text parts are still rendered (tool-only / thinking-only
//     bubbles).
//   • Rule C — terminal `status` flips only on `RunFinished` / `RunError`,
//     not on `TextMessageEnd`. T5 uses `status.type === 'running'` to
//     render streaming thinking expanded; once the run terminates the
//     bubble settles.

import type {
  AgUiEvent,
  ContextUsageInfo,
} from '../../shared/agui-types.ts';

export type { AgUiEvent } from '../../shared/agui-types.ts';
export type { ContextUsageInfo, ContextUsageBreakdown } from '../../shared/agui-types.ts';

// ─── Per-message terminal status ────────────────────────────────────────
//
// Mirrors the slice of assistant-ui's `MessageStatus` we actually care
// about in v0.1. Mapped 1:1 by `convertMessage` so T5 / T6 don't have to
// reinterpret. `'incomplete'` covers both cancel and error so the
// composer can render an "(interrupted)" or "(error)" affordance from
// the same code path.
export type MessageTerminalStatus =
  | { type: 'running' }
  | { type: 'complete'; reason: 'stop' | 'unknown' }
  | { type: 'incomplete'; reason: 'cancelled' | 'error'; error?: string };

// ─── Ordered assistant content parts ────────────────────────────────────
//
// Tagged union; tag = `type`. `convertMessage` maps these directly to
// assistant-ui's content-part shape:
//   • `text`      → built-in `{ type: 'text', text }`
//   • `thinking`  → custom `{ type: 'data-thinking', data }` (T5 widget)
//   • `tool-call` → custom `{ type: 'data-tool-call', data }` (T5 widget)
//
// Reducer rule: consecutive deltas of the same kind extend the LAST part
// of that kind. A delta of a different kind (or after a tool-call) opens
// a new part. Tool calls always open a new part (tools have unique ids).
// This naturally produces `[text(A), tool, text(B), thinking, …]` from
// the wire's source-ordered events.
export type TextPart = { type: 'text'; text: string };

export type ThinkingPart = { type: 'thinking'; thinking: string };

export type ToolCallPart = {
  type: 'tool-call';
  toolCallId: string;
  toolCallName: string;
  // JSON args, accumulated as `ToolCallArgs.delta` chunks arrive. May be
  // partial / unparseable until `ToolCallEnd`. T5 renders the raw text
  // and attempts a parse for pretty display.
  argsJson: string;
  // Set once `ToolCallResult` arrives. Absence means "still running" or
  // "no result yet".
  result?: string;
};

export type AssistantPart = TextPart | ThinkingPart | ToolCallPart;

// Back-compat alias so consumers that imported `ToolCallDisplay` keep
// working. Will be removed in T5 once it adopts the part union directly.
export type ToolCallDisplay = ToolCallPart;

// ─── Messages ───────────────────────────────────────────────────────────

export type UserMessage = {
  id: string;
  role: 'user';
  text: string;
};

export type AssistantMessage = {
  id: string;
  role: 'assistant';
  parts: AssistantPart[];
  status: MessageTerminalStatus;
};

export type ThreadMessage = UserMessage | AssistantMessage;

// ─── Top-level reducer state ────────────────────────────────────────────

export type RuntimeState = {
  messages: ThreadMessage[];
  // Thread-level "is a turn in progress?" flag, separate from per-message
  // status. Driven by `RunStarted` / `RunFinished` / `RunError`. The
  // composer reads this to decide whether to disable the input.
  isRunning: boolean;
  // Set on real `RunStarted`; cleared on `RunFinished` / `RunError`.
  // The synthetic `session-init` runId IS recorded here for diagnostic
  // but does NOT flip `isRunning` — see reducer carve-out.
  currentRunId?: string;
  // VIB-130 — `true` once the current run has produced ANY assistant
  // content (text delta, thinking delta, or tool call). Reset to `false`
  // on each real `RunStarted` so the activity indicator re-arms on every
  // turn — the prior "walk messages from tail" predicate misfired on
  // turn 2+ because the previous turn's completed assistant message was
  // still the tail at the moment the new `RunStarted` landed (and the
  // user message hadn't been dispatched into the reducer yet). Anchoring
  // the visibility to a per-run flag eliminates that race entirely.
  currentRunHasContent: boolean;
  // Last `RunError.message`. Cleared on next real `RunStarted` (so a
  // successful retry hides the banner) or after a 5s hook-owned timeout.
  lastError?: string;
  // VIB-151 — buffered mid-turn messages awaiting the next turn boundary
  // drain. Populated from `MidTurnPending` events (reducer rule:
  // upsert-by-id for replay idempotency); entries are removed when
  // `MidTurnCanceled` or `MidTurnDelivered` fires. FIFO; the composer's
  // pending banner renders them in array order. Empty by default.
  pendingMessages: PendingClientMessage[];
  // VIB-149 — last `ContextUsageInfo` from a `Custom { name: 'context_usage' }`
  // event. Authoritative `total_tokens` matches VK executor semantics; the
  // optional `breakdown` is informational only. Undefined until the first
  // emission of the session.
  contextUsage?: ContextUsageInfo;
};

// VIB-151 — client-side projection of a single pending entry. Mirrors
// the server's `PendingMessage` (id + text + ts) without coupling to
// server types directly.
export type PendingClientMessage = {
  id: string;
  text: string;
  ts: number;
};


export const initialState: RuntimeState = {
  messages: [],
  isRunning: false,
  currentRunHasContent: false,
  pendingMessages: [],
};

export type AgUiEventType = AgUiEvent['type'];
