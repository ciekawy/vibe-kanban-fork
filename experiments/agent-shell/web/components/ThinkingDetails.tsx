// Renders a `data-thinking` content part as a collapsible block.
//
// UX rule (per VIB-103 dispatch, amended for VIB-164):
//   • Default to open on first mount, regardless of whether the parent
//     message is currently running. This means live thinking streams in
//     visibly AND replayed thinking (e.g. VK history replay, page reload)
//     is visible on first view rather than silently collapsed behind a
//     "Thinking" summary the user may overlook.
//   • Auto-collapse only when the parent transitions running → not-running
//     (i.e., the user just watched it stream live and the run finished).
//     This preserves the post-streaming "clean up" of VIB-103.
//   • Replayed messages arrive in a single React render batch with
//     `status: complete` from the get-go — there is no running→done
//     transition, so the default-open initial state sticks. Pre-VIB-164
//     used `useState(isRunning)` which left replayed thinking collapsed.
// User toggles between transitions persist (the transition only fires
// when isRunning actually changes value).

import { useState } from 'react';
import Markdown from 'react-markdown';
import { useMessage, type DataMessagePartComponent } from '@assistant-ui/react';

type ThinkingData = { thinking: string };

export const ThinkingDetails: DataMessagePartComponent<ThinkingData> = ({
  data,
}) => {
  const isRunning = useMessage((s) => s.status?.type === 'running');
  // VIB-164 — default-open. Live mode keeps the "expanded while streaming"
  // experience; replay mode (no running→done transition) keeps the block
  // visible instead of collapsing it behind the summary.
  const [open, setOpen] = useState(true);
  const [prevIsRunning, setPrevIsRunning] = useState(isRunning);

  // React canonical "adjust state on prop change" pattern: detect a
  // transition during render and reset derived state. React discards the
  // in-progress render and re-runs with the new state. No effect needed,
  // and user toggles between transitions are preserved.
  if (isRunning !== prevIsRunning) {
    setPrevIsRunning(isRunning);
    // Only force a state change on a real transition. Mirror the running
    // value: true→false collapses (live stream just finished); false→true
    // re-expands (rare — e.g. a stale message somehow re-enters running).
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
