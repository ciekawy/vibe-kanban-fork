import type { SpawnHandle } from './spawn.ts';
import type { SessionLog } from './log.ts';
import type { SseChannel } from './sse.ts';
import type { Emitter } from './agui.ts';
import type {
  RunStarted,
  RunFinished,
  RunError,
} from '../shared/agui-types.ts';

export type SessionStatus = 'ready' | 'running' | 'failed';

// VIB-151 — soft mid-turn interrupt buffer entry. The `id` is server-
// assigned and surfaced to the client via `MidTurnPending`/`Canceled`/
// `Delivered` events so the UI can match banner rows to wire events.
export interface PendingMessage {
  id: string;
  text: string;
  // Server-side enqueue timestamp (ms epoch). Used to build the
  // `[USER MID-TURN] <ISO8601>` prefix at drain time per C3 §3 Model B.
  ts: number;
}

export type TurnOutcome = 'success' | 'failed' | 'cancelled';

export interface Session {
  id: string;
  cwd: string;
  status: SessionStatus;
  activeProc: SpawnHandle | undefined;
  currentRunId: string | undefined;
  cancelled: boolean;
  log: SessionLog;
  lastActivityAt: number;
  createdAt: number;
  // SSE channel for the (single) connected client. Replaced when a new
  // `GET /events` request arrives; closed when the client disconnects.
  channel: SseChannel | undefined;
  // Most recent `RunStarted` so a fresh `GET /events` connection can
  // replay it (per STORY-01 Scenario 5). Updated on every turn start.
  lastRunStarted: RunStarted | undefined;
  // VIB-108: terminal event of the last completed turn (RunFinished or
  // RunError). Replayed on SSE reconnect ONLY when `runId` matches the
  // replayed `lastRunStarted` — that guard keeps an in-flight turn (whose
  // RunStarted now points at a newer runId than the previously-completed
  // one held here) from getting a stale terminal event burst replayed
  // ahead of its real terminal event. Set by `runTurn`'s sink whenever
  // a terminal event flows through; never explicitly cleared (the runId
  // guard is the correctness mechanism).
  lastTurn: { runId: string; terminalEvent: RunFinished | RunError } | undefined;
  // Per-turn AG-UI emitter. `undefined` between turns. Set in `runTurn`,
  // cleared in its `finally` block. The cancel route calls `emitter.cancel()`
  // so the per-line state machine knows the turn was force-terminated.
  emitter: Emitter | undefined;
  // Set to true when the previous SSE channel was lost mid-turn so the
  // next reconnect can emit a `RunError { message: "channel_lost" }`
  // (STORY-01 Scenario 5). Cleared once the warning is delivered.
  channelLostMidTurn: boolean;
  // VIB-128: tracks whether claude has already persisted a session under
  // this UUID (i.e. whether `~/.claude/projects/<encoded-cwd>/<id>.jsonl`
  // exists from a prior spawn). The first spawn uses `--session-id <id>`
  // to initialise; subsequent spawns MUST use `--resume <id>` because
  // `--session-id` errors with `Session ID already in use` once the file
  // exists. Flipped by the route layer immediately after `spawnClaude`
  // returns, so even a spawn that subsequently exits with non-zero
  // doesn't leave the next turn trying `--session-id` again (claude has
  // already written the session metadata).
  claudeInitialized: boolean;
  // VIB-151 — soft mid-turn interrupt buffer. FIFO per C3 §3 Model B.
  // Populated by `POST /api/sessions/:id/pending` while a turn is in
  // flight (`status === 'running'`); drained inside the turn loop wrapper
  // at each successful turn boundary. Preserved across `failed` and
  // `cancelled` outcomes so the user decides what to do (manual retry
  // would still see the queue and can cancel pending entries before
  // a fresh `POST /messages` starts a new turn — that fresh turn does
  // NOT auto-drain because boundary draining is the wrapper's job and
  // applies only to turns started within the loop). Cleared on session
  // release as part of the GC'd session record.
  pendingMessages: PendingMessage[];
  // VIB-151 — outcome of the most recent completed turn. The turn-loop
  // wrapper (`runTurnLoop` in `routes.ts`) reads this to decide whether
  // to drain the pending queue at the boundary: only `'success'` triggers
  // a drain. `'failed'` / `'cancelled'` preserve the queue. `undefined`
  // before the first turn completes.
  lastTurnOutcome: TurnOutcome | undefined;
  // VIB-151 R1 — synchronous lock spanning the drain window between
  // `runTurn`'s finally (which flips `status` to `'ready'` synchronously)
  // and the wrapper's flip back to `'running'` for the drained turn.
  // Without this flag, the await points inside runTurn's finally (the
  // `turn_ended` + `turn_summary` log appends) and inside the wrapper
  // (the `MidTurnDelivered` emit + `mid_turn_drained` log append) yield
  // the event loop while `status === 'ready'`, letting a concurrent
  // `POST /messages` slip in and start a second `runTurnLoop` against
  // the same session. Set synchronously in runTurn's finally when
  // `lastTurnOutcome === 'success' && pendingMessages.length > 0`;
  // cleared synchronously in the wrapper after the new turn's status
  // flip (or in any early-break path that bypasses the drain). POST
  // `/messages` checks BOTH `status === 'ready'` AND `!drainInProgress`.
  drainInProgress: boolean;
}

export type AcquireResult =
  | { kind: 'acquired'; session: Session }
  | { kind: 'conflict'; existing: Session };

export const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
export const SWEEP_INTERVAL_MS = 30 * 1000;

let current: Session | undefined;

export function acquire(opts: {
  cwd: string;
  id: string;
  log: SessionLog;
}): AcquireResult {
  if (current) return { kind: 'conflict', existing: current };
  const now = Date.now();
  const session: Session = {
    id: opts.id,
    cwd: opts.cwd,
    status: 'ready',
    activeProc: undefined,
    currentRunId: undefined,
    cancelled: false,
    log: opts.log,
    lastActivityAt: now,
    createdAt: now,
    channel: undefined,
    lastRunStarted: undefined,
    lastTurn: undefined,
    emitter: undefined,
    channelLostMidTurn: false,
    claudeInitialized: false,
    pendingMessages: [],
    lastTurnOutcome: undefined,
    drainInProgress: false,
  };
  current = session;
  return { kind: 'acquired', session };
}

export function get(id: string): Session | undefined {
  return current?.id === id ? current : undefined;
}

export function peek(): Session | undefined {
  return current;
}

export async function release(id: string): Promise<void> {
  if (!current || current.id !== id) return;
  const s = current;
  current = undefined;
  if (s.activeProc) {
    try {
      await s.activeProc.cancel();
    } catch {
      /* swallowed; we're tearing down */
    }
  }
  if (s.channel) {
    try {
      await s.channel.close();
    } catch {
      /* swallowed; we're tearing down */
    }
    s.channel = undefined;
  }
  await s.log.append({ kind: 'session_released' });
  await s.log.close();
}

export function touch(session: Session): void {
  session.lastActivityAt = Date.now();
}

// Run one idle-sweep pass; exposed so tests can trigger it manually without
// waiting for the timer.
export async function idleSweep(now: number = Date.now()): Promise<void> {
  if (!current) return;
  if (current.status === 'running') return;
  if (now - current.lastActivityAt < IDLE_TIMEOUT_MS) return;
  await release(current.id);
}

let sweepHandle: ReturnType<typeof setInterval> | undefined;

export function startIdleSweep(): void {
  if (sweepHandle) return;
  sweepHandle = setInterval(() => {
    void idleSweep();
  }, SWEEP_INTERVAL_MS);
  // Don't keep the Bun process alive on this timer alone.
  if (typeof sweepHandle.unref === 'function') sweepHandle.unref();
}

export function stopIdleSweep(): void {
  if (sweepHandle) {
    clearInterval(sweepHandle);
    sweepHandle = undefined;
  }
}

// Test-only reset; clears the in-memory slot without invoking cancel/close.
// Production code paths must use `release` instead.
export function _resetForTest(): void {
  current = undefined;
}
