// Renders a `data-thinking` content part as a collapsible block.
//
// UX rule (per VIB-103 dispatch): while the parent assistant message is
// still running we force-expand the block so the user can watch thinking
// stream in real time; once the run terminates we default to collapsed.
// User toggles during streaming persist until isRunning transitions again.

import { useState } from 'react';
import Markdown from 'react-markdown';
import { useMessage, type DataMessagePartComponent } from '@assistant-ui/react';

type ThinkingData = { thinking: string };

export const ThinkingDetails: DataMessagePartComponent<ThinkingData> = ({
  data,
}) => {
  const isRunning = useMessage((s) => s.status?.type === 'running');
  const [open, setOpen] = useState(isRunning);
  const [prevIsRunning, setPrevIsRunning] = useState(isRunning);

  // React canonical "adjust state on prop change" pattern: detect a
  // transition during render and reset derived state. React discards the
  // in-progress render and re-runs with the new state. No effect needed,
  // and user toggles between transitions are preserved.
  if (isRunning !== prevIsRunning) {
    setPrevIsRunning(isRunning);
    setOpen(isRunning);
  }

  const text = data?.thinking ?? '';
  return (
    <details
      className="thinking"
      open={open}
      onToggle={(e) =>
        setOpen((e.currentTarget as HTMLDetailsElement).open)
      }
    >
      <summary>Thinking{isRunning ? '…' : ''}</summary>
      <div className="thinking-body">
        <Markdown>{text}</Markdown>
      </div>
    </details>
  );
};
