// Renders a `data-tool-call` content part as a compact single row by
// default (VIB-184): `[🔧] ToolName · <arg summary> · status-pill`.
// Clicking the row toggles inline expansion of args + result.
//
// The VIB-138 outer fold (`ToolSequenceFold`) wraps consecutive tool
// rows in a single "N tool calls" disclosure. Both nested and
// standalone tool calls share this same compact layout — the only
// difference is a tighter left inset when nested, so a burst reads as
// one indented block.
//
// VIB-174 — when the argsJson is a VK live consumer payload (shape:
// `{ action_type: {...}, status: {...} }`), the expanded body renders
// rich variants:
//   • FileEdit → inline diff via <pre> with diff-aware syntax classes
//   • AskUserQuestion → per-question option buttons that POST answers
//     through the approval-respond proxy. Force-expanded so the user
//     sees the question without an extra click.
// Detection is type-tagged on `action_type.action`, so non-VK tool
// calls continue to render via the original args+result path.
//
// VIB-184 — the prior auto-open-while-streaming behavior (VIB-138 /
// VIB-164 recipe) is dropped for compact rows. The row itself is
// always visible during streaming; exposing args mid-stream just adds
// noise. Pending-approval is the one exception — it force-expands so
// the AskUserQuestion buttons are immediately actionable.

import { useState } from "react";
import { useMessage, type DataMessagePartComponent } from "@assistant-ui/react";
import { useVkLive } from "../runtime/vkLiveContext.tsx";
import { summarizeToolArgs } from "./toolSummary";

export type ToolCallData = {
  toolCallId: string;
  toolCallName: string;
  argsJson: string;
  result?: string;
};

const TRUNCATE = 200;

function tryPretty(raw: string): string {
  if (!raw) return "";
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
  const shown = expanded || !tooLong ? text : text.slice(0, TRUNCATE) + "…";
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
          {expanded ? "show less" : `show more (${text.length} chars)`}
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
interface VkActionType {
  action: string;
  path?: string;
  changes?: VkFileChange[];
  questions?: VkAskQuestion[];
  command?: string;
}
type VkFileChange =
  | { action: "write"; content?: string }
  | { action: "delete" }
  | { action: "rename"; new_path?: string }
  | { action: "edit"; unified_diff?: string; has_line_numbers?: boolean };
interface VkAskQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}
type VkStatus =
  | { status: "pending_approval"; approval_id: string }
  | { status: "created" | "success" | "failed" | "timed_out" }
  | { status: "denied"; reason?: string | null };

function parseVkArgs(raw: string): VkArgsShape | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || !("action_type" in parsed)) {
    return undefined;
  }
  return parsed as VkArgsShape;
}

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
  if (change.action === "edit" && change.unified_diff) {
    return (
      <pre className="tool-pre vk-unified-diff">
        {renderDiffLines(change.unified_diff)}
      </pre>
    );
  }
  if (change.action === "write") {
    return (
      <div className="vk-file-write">
        <span className="vk-file-write-badge">new file</span>
        <pre className="tool-pre">{change.content ?? ""}</pre>
      </div>
    );
  }
  if (change.action === "delete") {
    return (
      <div className="vk-file-delete">
        <span className="vk-file-delete-badge">deleted</span>
      </div>
    );
  }
  if (change.action === "rename") {
    return (
      <div className="vk-file-rename">
        renamed → <code>{change.new_path}</code>
      </div>
    );
  }
  return null;
}

function renderDiffLines(diff: string) {
  const lines = diff.split("\n");
  return lines.map((line, i) => {
    let cls = "vk-diff-line";
    if (line.startsWith("+++") || line.startsWith("---")) {
      cls += " vk-diff-file-header";
    } else if (line.startsWith("@@")) {
      cls += " vk-diff-hunk";
    } else if (line.startsWith("+")) {
      cls += " vk-diff-add";
    } else if (line.startsWith("-")) {
      cls += " vk-diff-del";
    }
    return (
      <span key={i} className={cls}>
        {line}
        {"\n"}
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
  const allAnswered = questions.every((_, i) => (picks[i] ?? []).length > 0);
  const submit = async () => {
    if (!approvalId || !executionProcessId) return;
    if (!allAnswered) return;
    setSubmitted(true);
    await respondToApproval(
      approvalId,
      {
        status: "answered",
        answers: questions.map((q, i) => ({
          question: q.question,
          answer: picks[i] ?? [],
        })),
      },
      executionProcessId,
    );
  };
  return (
    <div
      className="tool-section vk-ask-user-question"
      data-testid="vk-ask-user-question"
    >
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
                  className={`vk-question-option${selected ? " selected" : ""}`}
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
        {submitted ? "Submitted" : "Submit answer"}
      </button>
    </div>
  );
}

interface ToolCardProps {
  data: ToolCallData;
  // VIB-184 — `nested` is now purely cosmetic (slight left inset). The
  // visual layout is identical to standalone; the row IS the compact
  // representation. Kept as an opt-in marker so a sequence fold can
  // tighten the inset and remove the assistant-message margin.
  nested?: boolean;
}

export function ToolCardView({ data, nested = false }: ToolCardProps) {
  const messageStatus = useMessage((s) => s.status);
  const { toolCallName, argsJson, result } = data ?? {
    toolCallId: "",
    toolCallName: "?",
    argsJson: "",
  };
  const cancelled =
    messageStatus?.type === "incomplete" &&
    messageStatus.reason === "cancelled";
  const vkArgs = parseVkArgs(argsJson);
  const isVkLive = vkArgs?.action_type !== undefined;
  const pendingApproval =
    vkArgs?.status?.status === "pending_approval"
      ? (vkArgs.status as { approval_id: string }).approval_id
      : undefined;
  const pill: { label: string; cls: string } = cancelled
    ? { label: "cancelled", cls: "tool-pill tool-pill-cancelled" }
    : pendingApproval
      ? { label: "awaiting approval", cls: "tool-pill tool-pill-pending" }
      : result !== undefined
        ? { label: "done", cls: "tool-pill tool-pill-done" }
        : { label: "pending", cls: "tool-pill tool-pill-pending" };

  // VIB-184 — default closed (compact row). Pending-approval force-opens
  // so the AskUserQuestion buttons are immediately visible. No
  // auto-open-while-streaming: the row + pill already communicate
  // streaming state without ballooning args/result mid-stream.
  const [open, setOpen] = useState(!!pendingApproval);

  // Rich VK rendering: detect by action_type discriminant.
  let richBody: React.ReactNode = null;
  if (isVkLive && vkArgs?.action_type) {
    const at = vkArgs.action_type;
    if (at.action === "file_edit" && at.path && Array.isArray(at.changes)) {
      richBody = <FileEditCard path={at.path} changes={at.changes} />;
    } else if (
      at.action === "ask_user_question" &&
      Array.isArray(at.questions)
    ) {
      richBody = (
        <AskUserQuestionCard
          questions={at.questions}
          approvalId={pendingApproval}
          executionProcessId={undefined}
        />
      );
    }
  }

  const summary = summarizeToolArgs(argsJson);
  return (
    <aside
      className={`tool-row${nested ? " tool-row-nested" : ""}`}
      data-testid="tool-row"
      data-tool-name={toolCallName}
      data-vk-live={isVkLive || undefined}
      data-open={open || undefined}
      data-nested={nested || undefined}
    >
      <button
        type="button"
        className="tool-row-trigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-chevron" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        <span className="tool-icon" aria-hidden="true">
          🔧
        </span>
        <span className="tool-name">{toolCallName}</span>
        {summary && (
          <>
            <span className="tool-summary-sep" aria-hidden="true">
              ·
            </span>
            <span className="tool-summary">{summary}</span>
          </>
        )}
        <span className={`${pill.cls} tool-row-pill`}>{pill.label}</span>
      </button>
      {open && (
        <div className="tool-row-body">
          {richBody}
          {!richBody && <Preview label="args" text={tryPretty(argsJson)} />}
          {result !== undefined && <Preview label="result" text={result} />}
        </div>
      )}
    </aside>
  );
}

export const ToolCard: DataMessagePartComponent<ToolCallData> = ({ data }) => {
  // Assistant-ui dispatch path: a single tool-call part from
  // convertMessage. After VIB-184 this still renders compactly — the
  // row IS the default visual; expanding is an explicit click.
  const safe: ToolCallData = data ?? {
    toolCallId: "",
    toolCallName: "?",
    argsJson: "",
  };
  return <ToolCardView data={safe} />;
};
