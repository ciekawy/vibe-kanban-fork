/**
 * AG-UI event subset emitted in v0.1 (TD §3.2).
 *
 * Pure TS types — no runtime dependency. Imported by both `server/` and `web/`
 * via the `shared` path mapping in `tsconfig.{server,web}.json`.
 *
 * Reasoning*, StateDelta/Snapshot, MessagesSnapshot are intentionally NOT
 * defined here; they are deferred to v0.2 (TD-FOLLOWUP-3).
 */

export type Role = 'user' | 'assistant' | 'tool';

export interface RunStarted {
  type: 'RunStarted';
  threadId: string;
  runId: string;
}

export type RunOutcome =
  | { type: 'success' }
  | { type: 'cancelled' };

export interface RunFinished {
  type: 'RunFinished';
  runId: string;
  outcome: RunOutcome;
}

export interface RunError {
  type: 'RunError';
  message: string;
  code?: string;
}

export interface TextMessageStart {
  type: 'TextMessageStart';
  messageId: string;
  role: 'user' | 'assistant';
}

export interface TextMessageContent {
  type: 'TextMessageContent';
  messageId: string;
  delta: string;
}

export interface TextMessageEnd {
  type: 'TextMessageEnd';
  messageId: string;
}

export interface ToolCallStart {
  type: 'ToolCallStart';
  toolCallId: string;
  toolCallName: string;
  parentMessageId: string;
}

export interface ToolCallArgs {
  type: 'ToolCallArgs';
  toolCallId: string;
  delta: string;
}

export interface ToolCallEnd {
  type: 'ToolCallEnd';
  toolCallId: string;
}

export interface ToolCallResult {
  type: 'ToolCallResult';
  toolCallId: string;
  content: string;
  role: 'tool';
}

// `Custom` is the v0.1 routing for thinking blocks (TD §3.2 rationale) plus
// out-of-band notifications: `run_cancelled`, `backend_reloaded`.
export interface CustomEvent {
  type: 'Custom';
  name: string;
  value: unknown;
}

export type AgUiEvent =
  | RunStarted
  | RunFinished
  | RunError
  | TextMessageStart
  | TextMessageContent
  | TextMessageEnd
  | ToolCallStart
  | ToolCallArgs
  | ToolCallEnd
  | ToolCallResult
  | CustomEvent;

export type AgUiEventType = AgUiEvent['type'];
