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
// out-of-band notifications: `run_cancelled`, `backend_reloaded`, and the
// `context_usage` payload from VIB-149 (carries the `ContextUsageInfo` shape
// emitted at message_start / result boundaries).
export interface CustomEvent {
  type: 'Custom';
  name: string;
  value: unknown;
}

// ─── VIB-151 — Soft mid-turn interrupt (turn-boundary buffering) ────────
//
// User types and submits while a turn is running. The server buffers the
// text in a per-session FIFO queue (`pendingMessages`) and emits
// `MidTurnPending`. The composer shows a "pending — will deliver at next
// turn boundary" banner.
//
// At turn boundary (current turn ends in `ready` status — success), the
// server drains the queue, emits `MidTurnDelivered { pendingIds, text,
// runId }`, and opens a fresh turn whose prompt is the concatenated
// drained text, each entry prefixed `[USER MID-TURN] <ISO8601> <text>`
// per C3 §3 Model B.
//
// `MidTurnCanceled` fires when the user dismisses a pending entry before
// delivery (DELETE /pending/:pendingId). Idempotent — removing an
// already-absent id is a no-op.
//
// Out of scope for v0.1 (= this issue): tool-call-boundary draining
// (= VIB-48 v0.2). Drain only at turn boundary; on `failed` / `cancelled`
// the queue is preserved so the user can decide what to do.

export interface MidTurnPending {
  type: 'MidTurnPending';
  pendingId: string;
  text: string;
  // Server-side enqueue timestamp (ms epoch). Used by the drain step to
  // build the `[USER MID-TURN] <ISO8601>` prefix; the UI can also surface
  // a relative-time hint ("2s ago") on the pending banner.
  ts: number;
}

export interface MidTurnCanceled {
  type: 'MidTurnCanceled';
  pendingId: string;
}

export interface MidTurnDelivered {
  type: 'MidTurnDelivered';
  // The pending ids drained in this boundary, in FIFO order. The reducer
  // removes any matching entries from its pending list (the wire is
  // authoritative — the client doesn't drain locally).
  pendingIds: string[];
  // The concatenated prompt text that opens the next turn. Each entry is
  // prefixed `[USER MID-TURN] <ISO8601 timestamp> <text>` and joined with
  // a blank line. Surfaced for debugging / UX (toast preview); the actual
  // next turn's user TextMessage triple carries the same text.
  text: string;
  // The new turn's runId — the immediately-following `RunStarted` event
  // matches this id. Useful for clients that animate the banner-to-bubble
  // transition.
  runId: string;
}

// VIB-149 — informational token breakdown. `null` means "not measured in
// this build"; the UI renders `—`. Optional fields (`?`) are reserved for
// future SDK additions and may be entirely absent. Per A3 §4: this shape
// is overlay only — it does NOT redefine `total_tokens`. The denominator
// stays the authoritative value computed by the backend executor (matches
// VK's `claude.rs:1853-1858` derivation, where `cache_read_input_tokens`
// IS counted toward total_tokens).
export interface ContextUsageBreakdown {
  system: number | null;
  messages: number | null;
  tools: number | null;
  files: number | null;
  cache_read: number | null;
  cache_creation: number | null;
  reasoning?: number | null;
}

export interface ContextUsageInfo {
  total_tokens: number;
  model_context_window: number;
  breakdown?: ContextUsageBreakdown;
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
  | CustomEvent
  | MidTurnPending
  | MidTurnCanceled
  | MidTurnDelivered;

export type AgUiEventType = AgUiEvent['type'];
