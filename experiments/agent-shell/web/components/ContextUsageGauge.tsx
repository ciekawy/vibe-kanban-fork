// VIB-149 — Token-usage gauge. Shape ported from VK's
// `packages/ui/src/components/ContextUsageGauge.tsx` (circular SVG, 4-tier
// status low/medium/high/critical at 50%/75%/90%, K/M number formatting).
//
// Two semantic anchors that MUST stay aligned with the source-of-truth:
//
//  1. `total_tokens` is authoritative and matches VK executor derivation
//     (`crates/executors/src/executors/claude.rs:1853-1858` ≡ input +
//     cache_creation_input + cache_read_input + output). Cache-read tokens
//     are counted in the denominator. The breakdown surface is overlay-only.
//  2. Categories not measured in this build are `null` and render as `—`
//     (NOT `0`), so users can distinguish "not tracked" from "tracked at
//     zero" unambiguously (per A3 §4 contract).
//
// Tap-to-reveal breakdown (NOT hover-only — A2 anti-pattern). Click/tap
// the gauge to toggle a popover next to it; Escape or outside click closes.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContextUsageInfo } from '../runtime/types.ts';

export interface ContextUsageGaugeProps {
  info: ContextUsageInfo | undefined;
  className?: string;
}

type StatusValue = 'empty' | 'low' | 'medium' | 'high' | 'critical';

function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return m % 1 === 0 ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

function deriveStatus(percentage: number): Exclude<StatusValue, 'empty'> {
  if (percentage < 50) return 'low';
  if (percentage < 75) return 'medium';
  if (percentage < 90) return 'high';
  return 'critical';
}

export function ContextUsageGauge({ info, className }: ContextUsageGaugeProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Close on Escape + outside click. Same affordances as the session
  // picker (consistent with the rest of agent-shell's popovers).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onClick = (e: MouseEvent): void => {
      if (!containerRef.current) return;
      if (e.target instanceof Node && containerRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const toggle = useCallback(() => {
    if (!info || info.model_context_window <= 0) return;
    setOpen((v) => !v);
  }, [info]);

  const hasData = !!info && info.model_context_window > 0;
  const percentage = hasData
    ? Math.min(100, (info.total_tokens / info.model_context_window) * 100)
    : 0;
  const status: StatusValue = hasData ? deriveStatus(percentage) : 'empty';
  const formattedUsed = hasData ? formatTokens(info.total_tokens) : '0';
  const formattedTotal = hasData ? formatTokens(info.model_context_window) : '0';

  // SVG geometry mirrors VK's gauge (radius 8, stroke 2, viewBox 20×20).
  const radius = 8;
  const strokeWidth = 2;
  const circumference = 2 * Math.PI * radius;
  const progress = Math.max(0, Math.min(1, percentage / 100));
  const dashOffset = circumference * (1 - progress);

  const label =
    status === 'empty'
      ? 'Context usage: not yet measured'
      : `Context usage ${Math.round(percentage)}% (${formattedUsed} / ${formattedTotal})`;

  return (
    <div
      ref={containerRef}
      className={`context-usage-gauge${className ? ` ${className}` : ''}`}
      data-testid="context-usage-gauge"
      data-status={status}
    >
      <button
        type="button"
        className="context-usage-gauge-btn"
        onClick={toggle}
        aria-expanded={open}
        aria-label={label}
        aria-disabled={!hasData}
        title={label}
        data-testid="context-usage-gauge-btn"
      >
        <svg
          viewBox="0 0 20 20"
          className="context-usage-gauge-svg"
          aria-hidden="true"
        >
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            className="context-usage-gauge-track"
            strokeWidth={strokeWidth}
          />
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            className={`context-usage-gauge-progress is-${status}`}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${circumference} ${circumference}`}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 10 10)"
          />
        </svg>
        <span
          className="context-usage-gauge-pct"
          data-testid="context-usage-gauge-pct"
        >
          {hasData ? `${Math.round(percentage)}%` : '—'}
        </span>
      </button>
      {open && hasData && (
        <ContextUsagePopover info={info} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

// Tap-to-reveal breakdown popover. Anchored below the gauge button.
// Renders one row per category; `null` values show as `—` so the user
// can tell unambiguously what's not measured.
function ContextUsagePopover({
  info,
  onClose,
}: {
  info: ContextUsageInfo;
  onClose: () => void;
}) {
  const breakdown = info.breakdown;
  const total = info.total_tokens;
  const window = info.model_context_window;
  const pct = Math.min(100, (total / window) * 100);

  return (
    <div
      className="context-usage-popover"
      data-testid="context-usage-popover"
      role="dialog"
      aria-label="Context usage breakdown"
    >
      <header className="context-usage-popover-header">
        <span className="context-usage-popover-title">Context</span>
        <button
          type="button"
          className="context-usage-popover-close"
          onClick={onClose}
          aria-label="Close breakdown"
          data-testid="context-usage-popover-close"
        >
          ×
        </button>
      </header>
      <div className="context-usage-popover-summary">
        <span>{`${Math.round(pct)}% — ${formatTokens(total)} / ${formatTokens(window)}`}</span>
      </div>
      <dl className="context-usage-popover-breakdown">
        <BreakdownRow label="system" value={breakdown?.system ?? null} />
        <BreakdownRow
          label="input + output"
          value={breakdown?.messages ?? null}
          hint="non-cached"
        />
        <BreakdownRow label="tools" value={breakdown?.tools ?? null} />
        <BreakdownRow label="files" value={breakdown?.files ?? null} />
        <BreakdownRow
          label="cache read"
          value={breakdown?.cache_read ?? null}
          hint="free"
        />
        <BreakdownRow
          label="cache creation"
          value={breakdown?.cache_creation ?? null}
        />
        {/* `reasoning?` is optional — only render when the SDK ever exposes it. */}
        {breakdown && 'reasoning' in breakdown && (
          <BreakdownRow
            label="reasoning"
            value={breakdown.reasoning ?? null}
          />
        )}
      </dl>
      <p className="context-usage-popover-note">
        Categories shown as <code>—</code> are not measured in this build.
        The <code>input + output</code> row is Claude&apos;s combined
        non-cached input (system prompt, tool defs, message bodies) plus
        assistant output. Cache-read tokens are <em>included</em> in the
        total but served at cache-rate.
      </p>
    </div>
  );
}

function BreakdownRow({
  label,
  value,
  hint,
}: {
  label: string;
  value: number | null;
  hint?: string;
}) {
  const display = value === null ? '—' : formatTokens(value);
  return (
    <div
      className="context-usage-popover-row"
      data-testid={`context-usage-row-${label.replace(/\s+/g, '-')}`}
      data-measured={value === null ? 'false' : 'true'}
    >
      <dt className="context-usage-popover-row-label">{label}</dt>
      <dd className="context-usage-popover-row-value">
        {display}
        {hint && value !== null && (
          <span className="context-usage-popover-row-hint"> ({hint})</span>
        )}
      </dd>
    </div>
  );
}

