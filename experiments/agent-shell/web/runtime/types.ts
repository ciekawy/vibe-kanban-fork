// Frontend runtime state types — TD §6.2 + VIB-107 carry-forward Rules A/B/C.
//
// `ThreadMessage` is the reducer's internal representation of a single chat
// message. It is NOT assistant-ui's `ThreadMessageLike` — that conversion is
// done by `convertMessage` in `useAgentShellRuntime.ts` (TD §6.4). Keeping a
// separate internal shape lets the reducer accumulate streaming deltas
// (text, thinking, tool-call args/results) without rebuilding assistant-ui's
// content-part array on every event.
//
// Carry-forward rules implemented here:
//   • Rule A — one host id per assistant turn. The assistant message's `id`
//     IS that host id; tool calls and thinking attach to it via that id.
//   • Rule B — empty TextMessage envelopes are valid. Assistant messages
//     with `text === ''` are still rendered (tool-only / thinking-only
//     bubbles).
//   • Rule C — `isComplete` flips only on `RunFinished`, not on
//     `TextMessageEnd`. T5 uses `isComplete === false` to render streaming
//     thinking expanded; once `RunFinished` arrives the bubble settles.

import type { AgUiEvent } from '../../shared/agui-types.ts';

export type { AgUiEvent } from '../../shared/agui-types.ts';

export type ToolCallDisplay = {
  toolCallId: string;
  toolCallName: string;
  // JSON args, accumulated as `ToolCallArgs.delta` chunks arrive. May be
  // partial / unparseable until `ToolCallEnd`. T5 renders the raw text and
  // attempts a parse for pretty display.
  argsJson: string;
  // Set once `ToolCallResult` arrives. Absence means "still running" or
  // "no result yet".
  result?: string;
};

export type UserMessage = {
  id: string;
  role: 'user';
  text: string;
};

export type AssistantMessage = {
  id: string;
  role: 'assistant';
  // Accumulated `TextMessageContent.delta`. May stay '' for tool-only or
  // thinking-only bubbles (Rule B).
  text: string;
  // Accumulated `Custom { name: 'thinking' }.value.delta`. T5 renders
  // <ThinkingDetails> expanded while `isComplete === false` (Rule C).
  thinking?: string;
  toolCalls: ToolCallDisplay[];
  // Rule C: false until `RunFinished`. `TextMessageEnd` is idempotent close,
  // not message-finished — an assistant turn may continue with more text or
  // tool blocks after `TextMessageEnd`.
  isComplete: boolean;
};

export type ThreadMessage = UserMessage | AssistantMessage;

export type RuntimeState = {
  messages: ThreadMessage[];
  isRunning: boolean;
  // Set on `RunStarted`; cleared on `RunFinished`/`RunError`.
  currentRunId?: string;
  // Last `RunError.message`. Cleared on next `RunStarted` (so a successful
  // retry hides the banner) or after a 5s timeout owned by the hook.
  lastError?: string;
};

export const initialState: RuntimeState = {
  messages: [],
  isRunning: false,
};

// Re-exported for the reducer + hook ergonomically. AgUiEvent is the
// discriminated union of all 11 events; helpers below narrow it.
export type AgUiEventType = AgUiEvent['type'];
