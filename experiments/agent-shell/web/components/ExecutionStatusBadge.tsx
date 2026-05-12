// VIB-149 — Execution status badge per A1 §A.4. Surfaces the 5 states
// from VK's `SessionChatBox.tsx:37-46` enum:
//
//   idle / running / queued / error / awaiting-approval
//
// v0.1 agent-shell only meaningfully exercises `idle` / `running` /
// `error`. `queued` and `awaiting-approval` are reserved for v0.2
// (concurrent UX, HITL) but the enum is rendered with full coverage so
// the v0.2 wiring is a one-line state change.
//
// Animation: subtle pulse on `running` only. Other states render static.

import type { CSSProperties } from 'react';
import type { ExecutionStatus } from './executionStatus.ts';

const STATUS_LABEL: Record<ExecutionStatus, string> = {
  idle: 'idle',
  running: 'running',
  queued: 'queued',
  error: 'error',
  'awaiting-approval': 'awaiting approval',
};

export interface ExecutionStatusBadgeProps {
  status: ExecutionStatus;
  className?: string;
  style?: CSSProperties;
}

export function ExecutionStatusBadge({
  status,
  className,
  style,
}: ExecutionStatusBadgeProps) {
  return (
    <span
      className={`exec-status-badge is-${status}${className ? ` ${className}` : ''}`}
      style={style}
      data-testid="exec-status-badge"
      data-status={status}
      role="status"
      aria-live="polite"
      aria-label={`Execution status: ${STATUS_LABEL[status]}`}
    >
      <span
        className="exec-status-badge-dot"
        aria-hidden="true"
      />
      <span className="exec-status-badge-label">{STATUS_LABEL[status]}</span>
    </span>
  );
}
