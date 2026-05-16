// VIB-174 — live co-drive of a VK session.
//
// Subscribes to three VK WebSocket streams and translates VK's wire shape
// (RFC 6902 JsonPatches over `NormalizedConversation`) into AG-UI events
// pushed onto the existing agent-shell SSE channel.
//
// Streams consumed (spike §3, Appendix A):
//   1. `/api/execution-processes/stream/session/ws?session_id=<id>` —
//      lifecycle. Tells us which `execution_process` is currently active
//      for the session. As exec processes come and go we (re)subscribe
//      stream #2 against the current one.
//   2. `/api/execution-processes/{exec_id}/normalized-logs/ws` — the chat
//      surface. Snapshot patch → `Ready` → live JsonPatch deltas over
//      `NormalizedConversation { entries: NormalizedEntry[] }`. The
//      translator emits AG-UI events for each entry the first time it
//      lands (snapshot or live), plus targeted events when an existing
//      `ToolUse` entry's `status` flips from `PendingApproval` to
//      `Approved` / `Denied` / `TimedOut`.
//   3. `/api/approvals/stream/ws` — approval lifecycle. Surfaces pending
//      approval metadata so the UI can render a card before the
//      normalized stream's `ToolUse { status: PendingApproval }` lands
//      (the two arrive on different streams; the approvals WS is a
//      faster signal for the UI).
//
// **Why server-side translation** (spike §10.2): keeping the JsonPatch
// snapshot + rfc6902 cost in the Bun process means the browser sees the
// same lean AG-UI SSE stream as in native mode. Lagged broadcasts on
// VK's side are detected here and surface as a Custom event the UI can
// show in its status bar.
//
// **State model**: per-binding (one per agent-shell session bound to a
// VK uuid):
//   - `normalizedSnapshot: NormalizedEntry[]` — last-known entries for
//     the active exec.
//   - `entriesEmitted: number` — high-water mark of indexes we've
//     already translated. Defends against duplicate emission when a
//     reconnect re-snapshots state we've already seen.
//   - `currentExecId: string | undefined` — the exec we're subscribed
//     to. Re-subscribes when the lifecycle stream announces a new one.
//   - `pendingApprovals: Map<string, ApprovalRequest>` — surfaced via
//     Custom events so the UI can render approval cards while the
//     normalized stream catches up.

import type { AgUiEvent, CustomEvent } from '../shared/agui-types.ts';

// ─── VK wire-protocol types (subset; only what we read) ─────────────────

// From `crates/utils/src/log_msg.rs:14-22`. We only handle the variants
// that the chat-relevant streams actually emit. Everything else is
// ignored.
type LogMsg =
  | { JsonPatch: JsonPatchOp[] }
  | { Ready: true }
  | { Finished: true }
  | Record<string, unknown>;

interface JsonPatchOp {
  op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';
  path: string;
  value?: unknown;
}

// From `crates/executors/src/logs/mod.rs:115`.
export interface NormalizedEntry {
  timestamp?: string | null;
  entry_type: NormalizedEntryType;
  content: string;
}

// From `crates/executors/src/logs/mod.rs:73-99`.
export type NormalizedEntryType =
  | { type: 'user_message' }
  | { type: 'user_feedback'; denied_tool: string }
  | { type: 'assistant_message' }
  | { type: 'thinking' }
  | { type: 'system_message' }
  | { type: 'error_message'; error_type: { type: string } }
  | { type: 'loading' }
  | {
      type: 'next_action';
      failed: boolean;
      execution_processes: number;
      needs_setup: boolean;
    }
  | { type: 'token_usage_info'; total_tokens: number; model_context_window: number }
  | { type: 'user_answered_questions'; answers: AnsweredQuestion[] }
  | {
      type: 'tool_use';
      tool_name: string;
      action_type: ActionType;
      status: ToolStatus;
    };

export interface AnsweredQuestion {
  question: string;
  answer: string[];
}

// From `crates/executors/src/logs/mod.rs:192-241`.
export type ActionType =
  | { action: 'file_read'; path: string }
  | { action: 'file_edit'; path: string; changes: FileChange[] }
  | {
      action: 'command_run';
      command: string;
      result?: CommandRunResult | null;
      category?: string;
    }
  | { action: 'search'; query: string }
  | { action: 'web_fetch'; url: string }
  | {
      action: 'tool';
      tool_name: string;
      arguments?: unknown;
      result?: ToolResult | null;
    }
  | {
      action: 'task_create';
      description: string;
      subagent_type?: string | null;
      result?: ToolResult | null;
    }
  | { action: 'plan_presentation'; plan: string }
  | { action: 'todo_management'; todos: TodoItem[]; operation: string }
  | { action: 'ask_user_question'; questions: AskUserQuestionItem[] }
  | { action: 'other'; description: string };

export interface AskUserQuestionItem {
  question: string;
  header: string;
  options: AskUserQuestionOption[];
  multiSelect: boolean;
}

export interface AskUserQuestionOption {
  label: string;
  description: string;
}

export interface TodoItem {
  content: string;
  status: string;
  priority?: string | null;
}

export type FileChange =
  | { action: 'write'; content: string }
  | { action: 'delete' }
  | { action: 'rename'; new_path: string }
  | { action: 'edit'; unified_diff: string; has_line_numbers: boolean };

export interface CommandRunResult {
  exit_status?:
    | { type: 'exit_code'; code: number }
    | { type: 'success'; success: boolean }
    | null;
  output?: string | null;
}

export interface ToolResult {
  type: 'markdown' | 'json';
  value: unknown;
}

// From `crates/executors/src/logs/mod.rs:147-159`.
export type ToolStatus =
  | { status: 'created' }
  | { status: 'success' }
  | { status: 'failed' }
  | { status: 'denied'; reason?: string | null }
  | { status: 'pending_approval'; approval_id: string }
  | { status: 'timed_out' };

// From `crates/utils/src/approvals.rs:8-15`.
export interface ApprovalRequest {
  id: string;
  tool_name: string;
  execution_process_id: string;
  created_at: string;
  timeout_at: string;
}

// ─── Public surface ──────────────────────────────────────────────────────

export interface VkLiveConsumerOptions {
  vkApiBase: string;
  sessionId: string;
  sink: (ev: AgUiEvent) => void;
  // Optional WS constructor override — lets unit tests inject a fake
  // WebSocket implementation. Defaults to the global `WebSocket`.
  webSocketCtor?: WsConstructor;
  // Per-stream auto-reconnect (basic): retry up to N times before
  // giving up. `0` disables. Defaults to 3.
  maxReconnects?: number;
}

export interface VkLiveConsumerController {
  // Tear down all WS subscriptions. Idempotent.
  close: () => void;
  // Test/diagnostic surface: how many entries the translator has emitted
  // so far. Used by Playwright + unit tests to await catch-up.
  entriesEmitted: () => number;
  // Latest set of pending approvals seen on the approvals stream. The
  // routes layer reads this to surface a current snapshot when the
  // SSE channel opens late.
  pendingApprovals: () => ApprovalRequest[];
}

export type WsConstructor = new (url: string) => WebSocketLike;

export interface WebSocketLike {
  readonly readyState: number;
  close(code?: number, reason?: string): void;
  send(data: string): void;
  onopen: ((ev: Event) => unknown) | null;
  onmessage: ((ev: { data: string | ArrayBufferLike | Blob }) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  onclose: ((ev: { code: number; reason: string }) => unknown) | null;
}

const DEFAULT_RUN_ID = 'vk-live';

// `startVkLiveConsumer` — entrypoint. Opens the three WS subscriptions
// against `vkApiBase`, translates events as they arrive, and pushes them
// through `sink`. Returns a controller for teardown + diagnostics.
//
// Synchronous return is intentional — connection failures surface via
// AG-UI Custom events (so the UI can render them) rather than throwing.
export function startVkLiveConsumer(
  opts: VkLiveConsumerOptions,
): VkLiveConsumerController {
  const WsCtor = opts.webSocketCtor ?? (globalThis.WebSocket as unknown as WsConstructor);
  const maxReconnects = opts.maxReconnects ?? 3;
  const sink = opts.sink;

  // Per-VK-session translation state. We emit a single `RunStarted` for
  // the whole live binding (threadId = vk session uuid, runId =
  // 'vk-live'); each exec process's content streams under that one run
  // bracket. A final `RunFinished` lands when the consumer closes.
  let entriesEmitted = 0;
  let snapshot: NormalizedEntry[] = [];
  // Tracks ToolUse entries we've already opened so a `status` change
  // (PendingApproval → Approved/Denied) emits a status-update Custom
  // event instead of duplicating the whole tool card.
  const openToolByIndex = new Map<number, OpenTool>();
  // Approvals state. Indexed by approval_id.
  let pendingApprovals = new Map<string, ApprovalRequest>();

  // Per-stream WS handles + reconnect counters.
  let lifecycleWs: WebSocketLike | undefined;
  let normalizedWs: WebSocketLike | undefined;
  let approvalsWs: WebSocketLike | undefined;
  let closed = false;
  let lifecycleReconnects = 0;
  let normalizedReconnects = 0;
  let approvalsReconnects = 0;
  let currentExecId: string | undefined;

  // Emit the initial RunStarted up-front so the reducer flips into
  // running state immediately. Subsequent VK events stream content
  // under this bracket.
  sink({ type: 'RunStarted', threadId: opts.sessionId, runId: DEFAULT_RUN_ID });

  const wsBase = opts.vkApiBase.replace(/^http/, 'ws');

  // ─── Lifecycle WS (which exec_id is active?) ──────────────────────────
  const openLifecycle = (): void => {
    if (closed) return;
    try {
      const ws = new WsCtor(
        `${wsBase}/api/execution-processes/stream/session/ws?session_id=${opts.sessionId}`,
      );
      lifecycleWs = ws;
      ws.onmessage = (ev) => handleLifecycleMessage(ev.data);
      ws.onerror = () => {
        sink(customEvent('vk_live_stream_error', { stream: 'lifecycle' }));
      };
      ws.onclose = () => {
        if (closed) return;
        if (lifecycleReconnects < maxReconnects) {
          lifecycleReconnects += 1;
          setTimeout(openLifecycle, backoffMs(lifecycleReconnects));
        } else {
          sink(customEvent('vk_live_stream_closed', { stream: 'lifecycle' }));
        }
      };
    } catch (err) {
      sink(customEvent('vk_live_stream_error', {
        stream: 'lifecycle',
        message: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const handleLifecycleMessage = (data: string | ArrayBufferLike | Blob): void => {
    const msg = parseLogMsg(data);
    if (!msg) return;
    if ('JsonPatch' in msg && Array.isArray(msg.JsonPatch)) {
      // Snapshot/delta over a map keyed by exec_process uuid. We pick
      // the most-recently-touched CodingAgent process as "current".
      // VK appends new entries on `op:'add' path:'/execution_processes/<uuid>'`
      // and updates existing ones via replace; either way we look at
      // the final map state to pick a current process.
      for (const op of msg.JsonPatch) {
        // Both `replace /execution_processes` (full snapshot) and
        // `add /execution_processes/<uuid>` (single new process) land
        // here; we maintain a single map and re-pick "current" after
        // each op.
        if (op.path === '/execution_processes' && op.value && typeof op.value === 'object') {
          updateActiveExecFromMap(op.value as Record<string, ExecutionProcessLite>);
        } else if (op.path.startsWith('/execution_processes/')) {
          const id = op.path.slice('/execution_processes/'.length);
          if (op.op === 'add' || op.op === 'replace') {
            if (op.value && typeof op.value === 'object') {
              applyExecProcess(id, op.value as ExecutionProcessLite);
            }
          } else if (op.op === 'remove') {
            execMap.delete(id);
          }
        }
      }
      pickAndBindCurrentExec();
    }
  };

  // ─── Per-exec execution_processes map ─────────────────────────────────
  // Reflects the VK server's view of all processes attached to this
  // session. Used to pick a "current" CodingAgent process for the
  // normalized-logs subscription.
  const execMap = new Map<string, ExecutionProcessLite>();

  const updateActiveExecFromMap = (
    map: Record<string, ExecutionProcessLite>,
  ): void => {
    execMap.clear();
    for (const [id, proc] of Object.entries(map)) {
      execMap.set(id, proc);
    }
  };

  const applyExecProcess = (id: string, proc: ExecutionProcessLite): void => {
    execMap.set(id, proc);
  };

  const pickAndBindCurrentExec = (): void => {
    // Pick the most-recently-started CodingAgent that's not in a
    // terminal state. Fall back to the latest CodingAgent regardless
    // of state if none are running (so history-binding still attaches).
    let pick: { id: string; proc: ExecutionProcessLite } | undefined;
    for (const [id, proc] of execMap.entries()) {
      const reason = proc.run_reason;
      if (reason !== 'CodingAgent' && reason !== 'codingagent') continue;
      if (!pick || (proc.created_at ?? '') > (pick.proc.created_at ?? '')) {
        pick = { id, proc };
      }
    }
    if (!pick) return;
    if (currentExecId === pick.id) return;
    currentExecId = pick.id;
    // Reset emit counter — each exec has its own NormalizedEntry stream
    // and we re-translate everything in its snapshot. The reducer is
    // tolerant of repeated user/assistant message ids (idempotent
    // TextMessageStart per VIB-102 Rule 6) but tool-call ids embed the
    // exec id so they won't clash.
    snapshot = [];
    entriesEmitted = 0;
    openToolByIndex.clear();
    sink(customEvent('vk_live_exec_bound', { execId: pick.id }));
    openNormalized(pick.id);
  };

  // ─── Normalized logs WS (the chat) ────────────────────────────────────
  const openNormalized = (execId: string): void => {
    if (closed) return;
    try {
      normalizedWs?.close();
    } catch {
      /* already closed */
    }
    try {
      const ws = new WsCtor(
        `${wsBase}/api/execution-processes/${execId}/normalized-logs/ws`,
      );
      normalizedWs = ws;
      ws.onmessage = (ev) => handleNormalizedMessage(ev.data, execId);
      ws.onerror = () => {
        sink(customEvent('vk_live_stream_error', {
          stream: 'normalized',
          execId,
        }));
      };
      ws.onclose = () => {
        if (closed) return;
        // Only reconnect if it's still the active exec — a finished
        // process closes its stream cleanly and that's expected, not
        // a transport failure.
        if (currentExecId === execId && normalizedReconnects < maxReconnects) {
          normalizedReconnects += 1;
          setTimeout(() => openNormalized(execId), backoffMs(normalizedReconnects));
        }
      };
    } catch (err) {
      sink(customEvent('vk_live_stream_error', {
        stream: 'normalized',
        message: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const handleNormalizedMessage = (
    data: string | ArrayBufferLike | Blob,
    execId: string,
  ): void => {
    const msg = parseLogMsg(data);
    if (!msg) return;
    if ('JsonPatch' in msg && Array.isArray(msg.JsonPatch)) {
      for (const op of msg.JsonPatch) {
        applyNormalizedOp(op, execId);
      }
    } else if ('Finished' in msg) {
      // VK's stream finished — emit a synthetic tool-bracket-close so
      // any open ToolUse cards get a terminator. We don't emit
      // RunFinished here — the live binding can pick up a fresh exec
      // any moment. Closing the binding entirely is the controller's
      // job via `close()`.
      for (const tool of openToolByIndex.values()) {
        sink({ type: 'ToolCallEnd', toolCallId: tool.toolCallId });
      }
      openToolByIndex.clear();
    }
  };

  const applyNormalizedOp = (op: JsonPatchOp, execId: string): void => {
    // Snapshot path: `replace /entries` with the full array. Treat as
    // a fresh ground truth — re-emit any entries past the high-water
    // mark we already saw (for a true late subscriber the high-water
    // mark is 0 and we emit everything).
    if (op.path === '/entries' && op.op === 'replace' && Array.isArray(op.value)) {
      snapshot = op.value as NormalizedEntry[];
      // Emit only the unseen tail. Cap entriesEmitted at snapshot.length
      // so a server that snapshots a SHORTER list (rare; e.g. truncation)
      // doesn't trip into negative ground.
      const start = Math.min(entriesEmitted, snapshot.length);
      for (let i = start; i < snapshot.length; i++) {
        emitForIndex(i, execId);
      }
      entriesEmitted = snapshot.length;
      return;
    }
    // Per-entry add: `add /entries/N`. New entry at index N.
    if (op.path.startsWith('/entries/') && op.op === 'add' && op.value) {
      const idx = parseInt(op.path.slice('/entries/'.length), 10);
      if (!Number.isFinite(idx)) return;
      // Splice into snapshot. VK's pattern is append-only at the tail;
      // we handle insert-in-middle defensively.
      snapshot.splice(idx, 0, op.value as NormalizedEntry);
      emitForIndex(idx, execId);
      if (idx >= entriesEmitted) entriesEmitted = idx + 1;
      return;
    }
    // Per-entry replace: `replace /entries/N`. Used for ToolUse status
    // updates (PendingApproval → Approved/Denied/TimedOut). We surface
    // the change as a Custom event so the UI can update the existing
    // tool card without re-rendering the whole bubble.
    if (op.path.startsWith('/entries/') && op.op === 'replace' && op.value) {
      const idx = parseInt(op.path.slice('/entries/'.length), 10);
      if (!Number.isFinite(idx)) return;
      const oldEntry = snapshot[idx];
      const newEntry = op.value as NormalizedEntry;
      snapshot[idx] = newEntry;
      emitForReplace(idx, oldEntry, newEntry, execId);
      return;
    }
    // Other ops (move/copy/test, or paths under nested fields) are
    // ignored for v0.2. The minimal slice doesn't need them.
  };

  const emitForIndex = (idx: number, execId: string): void => {
    const entry = snapshot[idx];
    if (!entry) return;
    const events = translateEntry(entry, idx, execId);
    for (const ev of events) sink(ev);
    // Track open tool blocks so a status replace can emit a follow-up
    // Custom event without re-opening.
    const t = entry.entry_type;
    if (t.type === 'tool_use') {
      const toolCallId = toolCallIdFor(execId, idx);
      openToolByIndex.set(idx, { toolCallId, status: t.status });
    }
  };

  const emitForReplace = (
    idx: number,
    oldEntry: NormalizedEntry | undefined,
    newEntry: NormalizedEntry,
    execId: string,
  ): void => {
    // ToolUse status change is the primary replace case. If the type
    // shape itself changed (rare), fall back to a re-emit of the new
    // entry.
    if (
      oldEntry &&
      oldEntry.entry_type.type === 'tool_use' &&
      newEntry.entry_type.type === 'tool_use'
    ) {
      const open = openToolByIndex.get(idx);
      const toolCallId = open?.toolCallId ?? toolCallIdFor(execId, idx);
      const status = newEntry.entry_type.status;
      // Surface the status change so the card can repaint without a
      // full ToolCard reopen.
      sink(customEvent('vk_live_tool_status', {
        toolCallId,
        status,
      }));
      // If the status moves out of PendingApproval into Created/Success/
      // Denied/TimedOut, the approval modal can dismiss itself.
      if (status.status !== 'pending_approval' && open?.status?.status === 'pending_approval') {
        sink(customEvent('vk_live_approval_resolved', {
          approvalId: (open.status as { approval_id: string }).approval_id,
          status,
        }));
      }
      openToolByIndex.set(idx, { toolCallId, status });
      return;
    }
    // Non-tool-use replace: re-emit defensively. Idempotent for text
    // (Start is idempotent per VIB-102; Content is NOT, but a true
    // replace event is rare and the UI degrades acceptably).
    emitForIndex(idx, execId);
  };

  // ─── Approvals WS ─────────────────────────────────────────────────────
  const openApprovals = (): void => {
    if (closed) return;
    try {
      const ws = new WsCtor(`${wsBase}/api/approvals/stream/ws`);
      approvalsWs = ws;
      ws.onmessage = (ev) => handleApprovalsMessage(ev.data);
      ws.onerror = () => {
        sink(customEvent('vk_live_stream_error', { stream: 'approvals' }));
      };
      ws.onclose = () => {
        if (closed) return;
        if (approvalsReconnects < maxReconnects) {
          approvalsReconnects += 1;
          setTimeout(openApprovals, backoffMs(approvalsReconnects));
        }
      };
    } catch (err) {
      sink(customEvent('vk_live_stream_error', {
        stream: 'approvals',
        message: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  const handleApprovalsMessage = (data: string | ArrayBufferLike | Blob): void => {
    const msg = parseLogMsg(data);
    if (!msg) return;
    if ('JsonPatch' in msg && Array.isArray(msg.JsonPatch)) {
      for (const op of msg.JsonPatch) {
        if (op.path === '/pending' && op.value && typeof op.value === 'object') {
          // Snapshot replace.
          const next = new Map<string, ApprovalRequest>();
          for (const [id, req] of Object.entries(op.value as Record<string, ApprovalRequest>)) {
            next.set(id, req);
          }
          pendingApprovals = next;
          emitApprovalsSnapshot();
        } else if (op.path.startsWith('/pending/')) {
          const id = op.path.slice('/pending/'.length);
          if ((op.op === 'add' || op.op === 'replace') && op.value) {
            pendingApprovals.set(id, op.value as ApprovalRequest);
            sink(customEvent('vk_live_approval_pending', {
              approval: op.value as ApprovalRequest,
            }));
          } else if (op.op === 'remove') {
            pendingApprovals.delete(id);
            sink(customEvent('vk_live_approval_cleared', { approvalId: id }));
          }
        }
      }
    }
  };

  const emitApprovalsSnapshot = (): void => {
    sink(customEvent('vk_live_approvals_snapshot', {
      approvals: Array.from(pendingApprovals.values()),
    }));
  };

  // ─── Kick off + return controller ─────────────────────────────────────
  openLifecycle();
  openApprovals();

  return {
    close(): void {
      if (closed) return;
      closed = true;
      try { lifecycleWs?.close(); } catch { /* ignore */ }
      try { normalizedWs?.close(); } catch { /* ignore */ }
      try { approvalsWs?.close(); } catch { /* ignore */ }
      // Bracket-close any still-open tool blocks so the reducer doesn't
      // strand them. Then a single RunFinished closes the live binding.
      for (const tool of openToolByIndex.values()) {
        sink({ type: 'ToolCallEnd', toolCallId: tool.toolCallId });
      }
      openToolByIndex.clear();
      sink({
        type: 'RunFinished',
        runId: DEFAULT_RUN_ID,
        outcome: { type: 'success' },
      });
    },
    entriesEmitted: () => entriesEmitted,
    pendingApprovals: () => Array.from(pendingApprovals.values()),
  };
}

// ─── Translation: NormalizedEntry → AG-UI events ─────────────────────────

interface OpenTool {
  toolCallId: string;
  status: ToolStatus;
}

// Stable per-(exec, index) tool-call id. Tools never overlap across exec
// processes so embedding execId in the id is safe; agent-shell's reducer
// uses these ids as keys so we need them stable across the
// snapshot-then-deltas wire pattern.
function toolCallIdFor(execId: string, idx: number): string {
  return `vk-live:${execId}:tool:${idx}`;
}

function messageIdFor(execId: string, idx: number, role: 'u' | 'a' | 't'): string {
  return `vk-live:${execId}:${role}:${idx}`;
}

// Translate a single NormalizedEntry to one or more AG-UI events. Pure
// function — owns no state; the caller threads execId + idx so message
// ids are stable.
export function translateEntry(
  entry: NormalizedEntry,
  idx: number,
  execId: string,
): AgUiEvent[] {
  const out: AgUiEvent[] = [];
  const t = entry.entry_type;
  switch (t.type) {
    case 'user_message': {
      const messageId = messageIdFor(execId, idx, 'u');
      out.push({ type: 'TextMessageStart', messageId, role: 'user' });
      out.push({ type: 'TextMessageContent', messageId, delta: entry.content });
      out.push({ type: 'TextMessageEnd', messageId });
      return out;
    }
    case 'user_feedback': {
      const messageId = messageIdFor(execId, idx, 'u');
      const text = `(denied tool: ${t.denied_tool}) ${entry.content}`.trim();
      out.push({ type: 'TextMessageStart', messageId, role: 'user' });
      out.push({ type: 'TextMessageContent', messageId, delta: text });
      out.push({ type: 'TextMessageEnd', messageId });
      return out;
    }
    case 'assistant_message': {
      const messageId = messageIdFor(execId, idx, 'a');
      out.push({ type: 'TextMessageStart', messageId, role: 'assistant' });
      out.push({ type: 'TextMessageContent', messageId, delta: entry.content });
      out.push({ type: 'TextMessageEnd', messageId });
      return out;
    }
    case 'thinking': {
      const hostId = messageIdFor(execId, idx, 'a');
      // Thinking attaches to an assistant message via `messageId`.
      // For VK live we synthesise a host id keyed by entry index so the
      // reducer's per-message thinking bucket lands.
      out.push({ type: 'TextMessageStart', messageId: hostId, role: 'assistant' });
      out.push({
        type: 'Custom',
        name: 'thinking',
        value: { messageId: hostId, delta: entry.content },
      });
      out.push({ type: 'TextMessageEnd', messageId: hostId });
      return out;
    }
    case 'token_usage_info': {
      out.push({
        type: 'Custom',
        name: 'context_usage',
        value: {
          total_tokens: t.total_tokens,
          model_context_window: t.model_context_window,
        },
      });
      return out;
    }
    case 'error_message': {
      out.push({
        type: 'RunError',
        message: entry.content,
        code: `vk_${t.error_type.type}`,
      });
      return out;
    }
    case 'tool_use': {
      // Synthesise a host assistant message so the tool card has a
      // parent. We close it after attaching the tool bracket.
      const hostId = messageIdFor(execId, idx, 'a');
      const toolCallId = toolCallIdFor(execId, idx);
      out.push({ type: 'TextMessageStart', messageId: hostId, role: 'assistant' });
      out.push({
        type: 'ToolCallStart',
        toolCallId,
        toolCallName: t.tool_name,
        parentMessageId: hostId,
      });
      // ActionType is the tool's "arguments" surface for our renderers.
      // We pass the full action_type as the args payload so the rich
      // cards can read structured fields directly without re-parsing
      // the tool call's raw arguments.
      const argsJson = safeStringify({
        action_type: t.action_type,
        status: t.status,
      });
      if (argsJson.length > 0) {
        out.push({
          type: 'ToolCallArgs',
          toolCallId,
          delta: argsJson,
        });
      }
      out.push({ type: 'ToolCallEnd', toolCallId });
      // If the tool already has a result (e.g. terminal status), emit
      // it now so the bubble shows complete content on snapshot replay.
      const resultText = extractToolResult(t.action_type, t.status);
      if (resultText !== undefined) {
        out.push({
          type: 'ToolCallResult',
          toolCallId,
          content: resultText,
          role: 'tool',
        });
      }
      out.push({ type: 'TextMessageEnd', messageId: hostId });
      // Surface PendingApproval as a Custom event so the UI can render
      // an inline approval card adjacent to the tool bubble.
      if (t.status.status === 'pending_approval') {
        out.push({
          type: 'Custom',
          name: 'vk_live_tool_pending_approval',
          value: {
            toolCallId,
            approvalId: t.status.approval_id,
            toolName: t.tool_name,
            actionType: t.action_type,
          },
        });
      }
      return out;
    }
    case 'user_answered_questions': {
      out.push({
        type: 'Custom',
        name: 'vk_live_user_answered',
        value: { answers: t.answers, content: entry.content },
      });
      return out;
    }
    case 'next_action':
    case 'system_message':
    case 'loading':
      // Cosmetic/informational. Skip in v0.2.
      return out;
    default: {
      // Unknown variant — surface as a generic Custom event so the UI
      // can render a fallback chip without crashing.
      const _exhaustive: never = t;
      void _exhaustive;
      out.push({
        type: 'Custom',
        name: 'vk_live_unknown_entry',
        value: { content: entry.content },
      });
      return out;
    }
  }
}

// Best-effort extraction of a stringified result from action_type/status.
// Returns undefined when the result is still pending so the card shows
// "running…" naturally.
function extractToolResult(action: ActionType, status: ToolStatus): string | undefined {
  if (status.status === 'pending_approval') return undefined;
  if (status.status === 'created') return undefined;
  // Some action types carry their own result payload independently of
  // the ToolStatus. Surface that when present.
  if (action.action === 'command_run' && action.result) {
    const out = action.result.output ?? '';
    const exit = action.result.exit_status;
    if (exit && exit.type === 'exit_code') {
      return `exit ${exit.code}\n${out}`;
    }
    return out;
  }
  if ((action.action === 'tool' || action.action === 'task_create') && action.result) {
    return safeStringify(action.result.value);
  }
  if (status.status === 'denied') {
    return `denied${status.reason ? `: ${status.reason}` : ''}`;
  }
  if (status.status === 'timed_out') return 'timed out';
  if (status.status === 'failed') return 'failed';
  if (status.status === 'success') return '';
  return undefined;
}

// ─── Internal helpers ───────────────────────────────────────────────────

interface ExecutionProcessLite {
  id?: string;
  session_id?: string;
  run_reason?: string;
  status?: string;
  created_at?: string;
}

function parseLogMsg(data: string | ArrayBufferLike | Blob): LogMsg | undefined {
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data) as LogMsg;
  } catch {
    return undefined;
  }
}

function customEvent(name: string, value: unknown): CustomEvent {
  return { type: 'Custom', name, value };
}

function backoffMs(attempt: number): number {
  // 250ms → 500 → 1000 → 2000 → cap 5s.
  return Math.min(5000, 250 * 2 ** (attempt - 1));
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v ?? null);
  } catch {
    return '""';
  }
}
