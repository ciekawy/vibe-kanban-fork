// Renders a `data-tool-call` content part: header + status pill + args
// (truncated + expandable) + result (when present).
//
// Args are pretty-printed via JSON.parse when possible; partial / streaming
// argsJson falls back to the raw text. Result and args are independently
// truncated past 200 chars with a per-section "show more" toggle.

import { useState } from 'react';
import {
  useMessage,
  type DataMessagePartComponent,
} from '@assistant-ui/react';

type ToolCallData = {
  toolCallId: string;
  toolCallName: string;
  argsJson: string;
  result?: string;
};

const TRUNCATE = 200;

function tryPretty(raw: string): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

interface PreviewProps {
  label: string;
  text: string;
}

function Preview({ label, text }: PreviewProps) {
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  const tooLong = text.length > TRUNCATE;
  const shown = expanded || !tooLong ? text : text.slice(0, TRUNCATE) + '…';
  return (
    <div className="tool-section">
      <div className="tool-section-label">{label}</div>
      <pre className="tool-pre">{shown}</pre>
      {tooLong && (
        <button
          type="button"
          className="tool-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'show less' : `show more (${text.length} chars)`}
        </button>
      )}
    </div>
  );
}

export const ToolCard: DataMessagePartComponent<ToolCallData> = ({ data }) => {
  // Parent message terminal status drives the cancelled→pill mapping.
  const messageStatus = useMessage((s) => s.status);
  const { toolCallName, argsJson, result } = data ?? {
    toolCallId: '',
    toolCallName: '?',
    argsJson: '',
  };
  const cancelled =
    messageStatus?.type === 'incomplete' && messageStatus.reason === 'cancelled';
  const pill: { label: string; cls: string } = cancelled
    ? { label: 'cancelled', cls: 'tool-pill tool-pill-cancelled' }
    : result !== undefined
      ? { label: 'done', cls: 'tool-pill tool-pill-done' }
      : { label: 'pending', cls: 'tool-pill tool-pill-pending' };
  return (
    <aside className="tool-card">
      <header className="tool-header">
        <span className="tool-name">Tool: {toolCallName}</span>
        <span className={pill.cls}>{pill.label}</span>
      </header>
      <Preview label="args" text={tryPretty(argsJson)} />
      {result !== undefined && <Preview label="result" text={result} />}
    </aside>
  );
};
