// Renders a `data-tool-call` content part: header + status pill + args
// (truncated + expandable) + result (when present).
//
// Args are pretty-printed via JSON.parse when possible; partial / streaming
// argsJson falls back to the raw text. Result and args are independently
// truncated past 200 chars with a per-section "show more" toggle.
//
// VIB-138 — two-level fold: the card itself is now collapsible. Default
// state mirrors VIB-164's `<ThinkingDetails>` recipe — open on mount so
// streaming activity is visible, then auto-collapse on the parent
// message's running→done transition. User toggles between transitions
// persist. Single tool-call sequences render this card directly (no
// outer wrapper); multi-tool sequences nest these inside
// `<ToolSequenceFold>` which keeps the inner card's own fold behavior.
//
// VIB-174 — when the argsJson is a VK live consumer payload (shape:
// `{ action_type: {...}, status: {...} }`), we render rich variants:
//   • FileEdit → inline diff via <pre> with diff-aware syntax classes
//   • AskUserQuestion → per-question option buttons that POST answers
//     through the approval-respond proxy
//   • Other action_types → degraded to the generic args+result view
// Detection is type-tagged on `action_type.action`, so non-VK tool calls
// continue to render via the original path.

import { useState } from 'react';
import {
  useMessage,
  type DataMessagePartComponent,
} from '@assistant-ui/react';
import { useVkLive } from '../runtime/vkLiveContext.tsx';
import { summarizeToolArgs } from './toolSummary';

export type ToolCallData = {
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

// VIB-174 — minimal subset of the VK NormalizedEntry payload we accept.
// `parseVkArgs` returns `undefined` when the shape doesn't match (e.g.
// pre-VK-live native tool calls) so the renderer can fall through to
// the generic args/result view without throwing.
interface VkArgsShape {
  action_type?: VkActionType;
  status?: VkStatus;
}
// `action` is always present (VK contract). We carry the rest as
// optional fields and runtime-guard each rich branch with explicit
// shape checks (handles forwards-compat with VK adding new variants).
interface VkActionType {
  action: string;
  path?: string;
  changes?: VkFileChange[];
  questions?: VkAskQuestion[];
  command?: string;
}
type VkFileChange =
  | { action: 'write'; content?: string }
  | { action: 'delete' }
  | { action: 'rename'; new_path?: string }
  | { action: 'edit'; unified_diff?: string; has_line_numbers?: boolean };
interface VkAskQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}
type VkStatus =
  | { status: 'pending_approval'; approval_id: string }
  | { status: 'created' | 'success' | 'failed' | 'timed_out' }
  | { status: 'denied'; reason?: string | null };

function parseVkArgs(raw: string): VkArgsShape | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('action_type' in parsed)
  ) {
    return undefined;
  }
  return parsed as VkArgsShape;
}

// FileEdit rich card: render the unified_diff in a styled <pre>. The
// spike noted react-diff-view as a candidate; we render via a simple
// <pre> with class-based syntax highlighting for v0.2 to avoid pulling
// in another dependency. Diff lines starting with `+` / `-` / `@@` are
// wrapped in <span> classes that the stylesheet colours.
function FileEditCard({
  path,
  changes,
}: {
  path: string;
  changes: VkFileChange[];
}) {
  return (
    <div className="tool-section vk-file-edit">
      <div className="tool-section-label">
        FileEdit: <code className="vk-file-edit-path">{path}</code>
      </div>
      {changes.map((c, i) => (
        <FileChangeView key={i} change={c} />
      ))}
    </div>
  );
}

function FileChangeView({ change }: { change: VkFileChange }) {
  if (change.action === 'edit' && change.unified_diff) {
    return (
      <pre className="tool-pre vk-unified-diff">
        {renderDiffLines(change.unified_diff)}
      </pre>
    );
  }
  if (change.action === 'write') {
    return (
      <div className="vk-file-write">
        <span className="vk-file-write-badge">new file</span>
        <pre className="tool-pre">{change.content ?? ''}</pre>
      </div>
    );
  }
  if (change.action === 'delete') {
    return (
      <div className="vk-file-delete">
        <span className="vk-file-delete-badge">deleted</span>
      </div>
    );
  }
  if (change.action === 'rename') {
    return (
      <div className="vk-file-rename">
        renamed → <code>{change.new_path}</code>
      </div>
    );
  }
  return null;
}

function renderDiffLines(diff: string) {
  // Pure-functional render: walk lines, wrap each in a span keyed by
  // index. Hunk headers (`@@`) and file headers (`+++` / `---`) get
  // their own classes so the stylesheet can color them differently.
  const lines = diff.split('\n');
  return lines.map((line, i) => {
    let cls = 'vk-diff-line';
    if (line.startsWith('+++') || line.startsWith('---')) {
      cls += ' vk-diff-file-header';
    } else if (line.startsWith('@@')) {
      cls += ' vk-diff-hunk';
    } else if (line.startsWith('+')) {
      cls += ' vk-diff-add';
    } else if (line.startsWith('-')) {
      cls += ' vk-diff-del';
    }
    return (
      <span key={i} className={cls}>
        {line}
        {'\n'}
      </span>
    );
  });
}

// AskUserQuestion rich card. Renders the question header + options as
// clickable buttons. Selecting an option resolves the underlying
// approval with `status: 'answered'` via the proxy.
function AskUserQuestionCard({
  questions,
  approvalId,
  executionProcessId,
}: {
  questions: VkAskQuestion[];
  approvalId?: string;
  executionProcessId?: string;
}) {
  const { respondToApproval } = useVkLive();
  const [submitted, setSubmitted] = useState(false);
  // Track current selection per question. For multiSelect we maintain a
  // Set; for single-select we just track the chosen label.
  const [picks, setPicks] = useState<Record<number, string[]>>({});
  const togglePick = (qIdx: number, label: string, multi: boolean) => {
    setPicks((prev) => {
      const cur = prev[qIdx] ?? [];
      if (!multi) return { ...prev, [qIdx]: [label] };
      return {
        ...prev,
        [qIdx]: cur.includes(label)
          ? cur.filter((l) => l !== label)
          : [...cur, label],
      };
    });
  };
  const allAnswered = questions.every(
    (_, i) => (picks[i] ?? []).length > 0,
  );
  const submit = async () => {
    if (!approvalId || !executionProcessId) return;
    if (!allAnswered) return;
    setSubmitted(true);
    await respondToApproval(
      approvalId,
      {
        status: 'answered',
        answers: questions.map((q, i) => ({
          question: q.question,
          answer: picks[i] ?? [],
        })),
      },
      executionProcessId,
    );
  };
  return (
    <div className="tool-section vk-ask-user-question" data-testid="vk-ask-user-question">
      <div className="tool-section-label">Question</div>
      {questions.map((q, qIdx) => (
        <div key={qIdx} className="vk-question">
          <div className="vk-question-header">{q.header}</div>
          <div className="vk-question-text">{q.question}</div>
          <div className="vk-question-options">
            {q.options.map((o) => {
              const selected = (picks[qIdx] ?? []).includes(o.label);
              return (
                <button
                  type="button"
                  key={o.label}
                  className={`vk-question-option${selected ? ' selected' : ''}`}
                  onClick={() => togglePick(qIdx, o.label, q.multiSelect)}
                  disabled={submitted}
                  data-testid="vk-question-option"
                >
                  <span className="vk-question-option-label">{o.label}</span>
                  {o.description && (
                    <span className="vk-question-option-desc">
                      {o.description}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <button
        type="button"
        className="vk-question-submit"
        onClick={() => void submit()}
        disabled={submitted || !allAnswered || !approvalId}
        data-testid="vk-question-submit"
      >
        {submitted ? 'Submitted' : 'Submit answer'}
      </button>
    </div>
  );
}

interface ToolCardProps {
  data: ToolCallData;
  // VIB-138 — when nested inside `<ToolSequenceFold>`, the outer fold
  // owns the open/close behavior for the whole sequence. Inner cards
  // then default to collapsed (sequence already showed a summary line).
  // When rendered standalone (single tool call), the card owns its own
  // disclosure and defaults to open while the parent message is running.
  nested?: boolean;
}

export function ToolCardView({ data, nested = false }: ToolCardProps) {
  // Parent message terminal status drives the cancelled→pill mapping AND
  // the default-open-during-streaming behavior (VIB-164 recipe).
  const messageStatus = useMessage((s) => s.status);
  const isRunning = messageStatus?.type === 'running';
  const { toolCallName, argsJson, result } = data ?? {
    toolCallId: '',
    toolCallName: '?',
    argsJson: '',
  };
  const cancelled =
    messageStatus?.type === 'incomplete' && messageStatus.reason === 'cancelled';
  const vkArgs = parseVkArgs(argsJson);
  const isVkLive = vkArgs?.action_type !== undefined;
  const pendingApproval =
    vkArgs?.status?.status === 'pending_approval'
      ? (vkArgs.status as { approval_id: string }).approval_id
      : undefined;
  const pill: { label: string; cls: string } = cancelled
    ? { label: 'cancelled', cls: 'tool-pill tool-pill-cancelled' }
    : pendingApproval
      ? { label: 'awaiting approval', cls: 'tool-pill tool-pill-pending' }
      : result !== undefined
        ? { label: 'done', cls: 'tool-pill tool-pill-done' }
        : { label: 'pending', cls: 'tool-pill tool-pill-pending' };

  // VIB-138 — disclosure state. Standalone cards mirror ThinkingDetails:
  // default open, auto-collapse on running→done. Nested cards (inside
  // ToolSequenceFold) default collapsed — the outer fold already showed
  // the user a summary, so a fully-expanded inner card would defeat the
  // point of the two-level fold. Pending-approval keeps the card open
  // regardless of nesting so the user sees the rich card immediately.
  const [open, setOpen] = useState(nested ? !!pendingApproval : true);
  const [prevIsRunning, setPrevIsRunning] = useState(isRunning);
  if (isRunning !== prevIsRunning) {
    setPrevIsRunning(isRunning);
    // Only auto-toggle for standalone cards. Nested cards are owned by
    // the outer fold's transition logic; collapsing them here would
    // double-close (the outer collapses too on this transition).
    if (!nested) setOpen(isRunning);
  }

  // Rich VK rendering: detect by action_type discriminant.
  let richBody: React.ReactNode = null;
  if (isVkLive && vkArgs?.action_type) {
    const at = vkArgs.action_type;
    if (at.action === 'file_edit' && at.path && Array.isArray(at.changes)) {
      richBody = <FileEditCard path={at.path} changes={at.changes} />;
    } else if (at.action === 'ask_user_question' && Array.isArray(at.questions)) {
      richBody = (
        <AskUserQuestionCard
          questions={at.questions}
          approvalId={pendingApproval}
          // The proxy needs execution_process_id but we don't carry it
          // through the args payload yet. Pass undefined for v0.2; the
          // submit will no-op (button disabled) until the dedicated
          // approval card (which DOES have it via the approvals WS) is
          // used. This keeps the rich UX visible while the actual answer
          // submission still routes through the approvals-list cards.
          executionProcessId={undefined}
        />
      );
    }
  }

  const summary = summarizeToolArgs(argsJson);
  return (
    <aside
      className="tool-card"
      data-vk-live={isVkLive || undefined}
      data-open={open || undefined}
      data-nested={nested || undefined}
    >
      <header className="tool-header">
        <button
          type="button"
          className="tool-disclosure"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="tool-chevron" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          <span className="tool-icon" aria-hidden="true">🔧</span>
          <span className="tool-name">{toolCallName}</span>
          {summary && (
            <>
              <span className="tool-summary-sep" aria-hidden="true">·</span>
              <span className="tool-summary">{summary}</span>
            </>
          )}
        </button>
        <span className={pill.cls}>{pill.label}</span>
      </header>
      {open && (
        <div className="tool-body">
          {richBody}
          {!richBody && <Preview label="args" text={tryPretty(argsJson)} />}
          {result !== undefined && <Preview label="result" text={result} />}
        </div>
      )}
    </aside>
  );
}

export const ToolCard: DataMessagePartComponent<ToolCallData> = ({ data }) => {
  // Assistant-ui dispatch path: always standalone (single tool-call part
  // from convertMessage). Multi-tool sequences are routed to
  // `<ToolSequenceFold>` which then nests `<ToolCardView nested />`.
  const safe: ToolCallData = data ?? {
    toolCallId: '',
    toolCallName: '?',
    argsJson: '',
  };
  return <ToolCardView data={safe} />;
};
