import type { SpawnHandle } from './spawn.ts';
import type { SessionLog } from './log.ts';

export type SessionStatus = 'ready' | 'running' | 'failed';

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
