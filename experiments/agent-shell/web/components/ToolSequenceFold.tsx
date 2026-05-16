// VIB-138 — outer fold for a consecutive run of tool calls within a
// single assistant turn. Default open while the parent message is
// running (so streaming tools are visible), auto-collapse on the
// running→done transition (mirrors VIB-164 ThinkingDetails).
//
// Singletons never reach this component: convertMessage routes a single
// tool-call to `data-tool-call` directly, so the user never sees a
// "1 tool calls" wrapper. Two or more consecutive tool-calls (no
// text/thinking interleave) form one sequence and are rendered here.
//
// Inner cards are <ToolCardView nested /> so they default collapsed when
// the outer fold is opened (the outer summary already showed the user
// what these are; expanding everything would defeat the point of the
// two-level fold). The user can still click any inner card to drill in.

import { useState } from 'react';
import {
  useMessage,
  type DataMessagePartComponent,
} from '@assistant-ui/react';
import { ToolCardView, type ToolCallData } from './ToolCard';

export type ToolSequenceData = {
  calls: ToolCallData[];
};

// Cap the displayed tool-name list in the summary; long bursts truncate
// to "Read, Bash, Edit, … (+3 more)" so the summary line stays single-row.
const NAMES_INLINE = 5;

function summarizeNames(calls: ToolCallData[]): string {
  const names = calls.map((c) => c.toolCallName);
  if (names.length <= NAMES_INLINE) return names.join(', ');
  const shown = names.slice(0, NAMES_INLINE).join(', ');
  return `${shown}, … (+${names.length - NAMES_INLINE} more)`;
}

export const ToolSequenceFold: DataMessagePartComponent<ToolSequenceData> = ({
  data,
}) => {
  const isRunning = useMessage((s) => s.status?.type === 'running');
  // Default open during streaming so live tool activity is visible;
  // auto-collapse on running→done. User toggles between transitions
  // persist (same recipe as ThinkingDetails post-VIB-164).
  const [open, setOpen] = useState(true);
  const [prevIsRunning, setPrevIsRunning] = useState(isRunning);
  if (isRunning !== prevIsRunning) {
    setPrevIsRunning(isRunning);
    setOpen(isRunning);
  }

  const calls = data?.calls ?? [];
  // Defensive: a singleton sneaking in (shouldn't happen post-convertMessage,
  // but keeps render robust) renders as a single non-nested card so the
  // user never sees a "1 tool calls" wrapper.
  if (calls.length <= 1) {
    if (calls.length === 0) return null;
    return <ToolCardView data={calls[0]} />;
  }

  return (
    <section
      className="tool-sequence"
      data-open={open || undefined}
      data-testid="tool-sequence-fold"
    >
      <button
        type="button"
        className="tool-sequence-summary"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-chevron" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
        <span className="tool-icon" aria-hidden="true">🔧</span>
        <span className="tool-sequence-count">
          {calls.length} tool calls
        </span>
        <span className="tool-summary-sep" aria-hidden="true">·</span>
        <span className="tool-sequence-names">{summarizeNames(calls)}</span>
      </button>
      {open && (
        <div className="tool-sequence-body">
          {calls.map((c: ToolCallData) => (
            <ToolCardView key={c.toolCallId} data={c} nested />
          ))}
        </div>
      )}
    </section>
  );
};
