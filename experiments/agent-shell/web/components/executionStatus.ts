// VIB-149 — Pure helpers for `ExecutionStatusBadge`. Lives in its own
// module so `ExecutionStatusBadge.tsx` only exports React components
// (the project enforces `react-refresh/only-export-components`).

export type ExecutionStatus =
  | 'idle'
  | 'running'
  | 'queued'
  | 'error'
  | 'awaiting-approval';

// Derive the execution status from agent-shell's current runtime state.
// `error` wins if a sticky banner is set. Otherwise `running` follows
// `isRunning`. `queued` / `awaiting-approval` are reserved for v0.2 — the
// caller can override via the `override` arg once those states are wired.
export function deriveExecutionStatus(opts: {
  isRunning: boolean;
  lastError: string | undefined;
  override?: ExecutionStatus;
}): ExecutionStatus {
  if (opts.override) return opts.override;
  if (opts.lastError) return 'error';
  if (opts.isRunning) return 'running';
  return 'idle';
}
