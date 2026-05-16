// App shell: header + <MessageList/> + <Composer/>. The whole shell is
// remounted on "New session" by bumping a key on <AppShell/>; the runtime
// hook re-creates a backend session on mount.

import {
  useCallback,
  useEffect,
  useState,
  type ChangeEventHandler,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useSettings } from './runtime/settings.ts';
import { ComposerPrimitive } from '@assistant-ui/react';
import {
  AssistantRuntimeProvider,
  useAgentShellRuntime,
  type VkApprovalRequest,
  type VkApprovalOutcome,
} from './runtime/useAgentShellRuntime.ts';
import { VkLiveProvider } from './runtime/vkLiveContext.tsx';
import { MessageList } from './components/MessageList';
import { Composer } from './components/Composer';
import { SessionPicker } from './components/SessionPicker';
import { SettingsTrigger } from './components/SettingsTrigger';
import { ContextUsageGauge } from './components/ContextUsageGauge';
import { ExecutionStatusBadge } from './components/ExecutionStatusBadge';
import { deriveExecutionStatus } from './components/executionStatus';

// VIB-136 — model + reasoning-effort selectors persisted in
// localStorage. State is `string | undefined`: `undefined` means the
// operator has NOT explicitly chosen an override, so the POST body
// omits the field and the server falls back to its env default
// (`CLAUDE_MODEL` / `CLAUDE_EFFORT`) or the CLI default. Round-1
// review fix — the prior version posted hardcoded UI defaults on every
// untouched session, silently overriding env-based configuration.
//
// The selector menu includes an explicit "Default (env)" option at the
// top so the user can also opt back to env after having chosen an
// override; selecting it clears localStorage and resets state to
// `undefined`.
const MODEL_STORAGE_KEY = 'agent-shell-model';
const EFFORT_STORAGE_KEY = 'agent-shell-effort';

const MODEL_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'claude-opus-4-7', label: 'Opus 4.7' },
  { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
  { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
];

const EFFORT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

// Reads a stored override from localStorage, returning `undefined`
// when the value is missing, storage is disabled, or the value is no
// longer in the allow-list. The `allowed` check guards against a
// previously-shipped option being removed (`localStorage` carries
// it forward across deploys; the dropdown won't show it anymore).
function readStoredOverride(
  key: string,
  allowed: ReadonlyArray<string>,
): string | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && allowed.includes(raw)) return raw;
  } catch {
    /* storage disabled — treat as no override */
  }
  return undefined;
}

export function App() {
  const [sessionVersion, setSessionVersion] = useState(0);
  const newSession = useCallback(() => {
    setSessionVersion((v) => v + 1);
  }, []);
  // VIB-162 — propagate `chatDensity` to `<body data-density="...">` so
  // the CSS density tokens flip globally (including Radix-portalled
  // surfaces like SettingsPanel itself, which renders under body). The
  // hook lives on `App`, not `AppShell`, so the attribute survives the
  // "New session" key bump that remounts AppShell. Cleanup removes the
  // attribute on unmount so a teardown (HMR, route change) doesn't
  // leave a stale density on a re-mount that lacks the hook.
  const {
    settings: { chatDensity },
  } = useSettings();
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.setAttribute('data-density', chatDensity);
    return () => {
      // Only remove if we still own the value — otherwise a remount race
      // could clobber a later mount's write. In practice App only
      // mounts once per page, so the equality check is belt-and-braces.
      if (document.body.getAttribute('data-density') === chatDensity) {
        document.body.removeAttribute('data-density');
      }
    };
  }, [chatDensity]);
  return <AppShell key={sessionVersion} onNewSession={newSession} />;
}

function AppShell({ onNewSession }: { onNewSession: () => void }) {
  // VIB-136 — selector state lives at the App level so it survives the
  // "New session" key bump on `<AppShell/>` *only by virtue of the
  // remount restoring from localStorage* (the bump unmounts/remounts
  // AppShell, so any state held inside is wiped). Reading from
  // localStorage on each mount via the lazy initialiser keeps the
  // UX consistent: the user's selection persists across new sessions
  // AND across page reloads. Writing happens in the change handlers
  // below — not in a useEffect — so we don't double-write on mount.
  //
  // Round-1 review fix: state is `string | undefined`. `undefined`
  // means "no explicit choice yet" → the POST body omits the field
  // and the server falls back to its env default. This preserves the
  // pre-VIB-136 "no body fields → env defaults flow" path for every
  // untouched session.
  const [model, setModelState] = useState<string | undefined>(() =>
    readStoredOverride(
      MODEL_STORAGE_KEY,
      MODEL_OPTIONS.map((o) => o.value),
    ),
  );
  const [effort, setEffortState] = useState<string | undefined>(() =>
    readStoredOverride(
      EFFORT_STORAGE_KEY,
      EFFORT_OPTIONS.map((o) => o.value),
    ),
  );

  // `next === undefined` is the explicit "Default (env)" choice. It
  // both clears state AND removes the stored value, so a subsequent
  // page reload also lands back on the env default.
  const setModel = useCallback((next: string | undefined) => {
    setModelState(next);
    if (typeof window === 'undefined') return;
    try {
      if (next === undefined) {
        window.localStorage.removeItem(MODEL_STORAGE_KEY);
      } else {
        window.localStorage.setItem(MODEL_STORAGE_KEY, next);
      }
    } catch {
      /* storage disabled — selection still applies for this tab */
    }
  }, []);
  const setEffort = useCallback((next: string | undefined) => {
    setEffortState(next);
    if (typeof window === 'undefined') return;
    try {
      if (next === undefined) {
        window.localStorage.removeItem(EFFORT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(EFFORT_STORAGE_KEY, next);
      }
    } catch {
      /* storage disabled — selection still applies for this tab */
    }
  }, []);

  const {
    runtime,
    sessionId,
    state,
    sseError,
    cwdMissing,
    cwd,
    activeSessionCwd,
    setCwd,
    submitPending,
    cancelPending,
    readOnly,
    vkLive,
    vkPendingApprovals,
    respondToApproval,
  } = useAgentShellRuntime({ model, effort });

  // "New session" path: best-effort DELETE the current session so the
  // server-side single-slot is freed before remount; the parent's key bump
  // then drops this subtree and the fresh hook auto-POSTs a new session.
  // POST /api/sessions/:id/cancel only stops the in-flight run — it leaves
  // the slot occupied, so a follow-up POST /api/sessions would 409 and the
  // hook would adopt the same id (no recovery). DELETE is the correct path.
  //
  // VIB-118 — clear the URL path BEFORE remount so the fresh mount's URL
  // probe returns undefined (otherwise the just-deleted id would 404 on
  // restore and the create-effect would still run, but with a transient
  // sseError flash on the 404 path). `replaceState` keeps the back button
  // sane; we preserve `?cwd=` so the cwd-resolution chain still applies.
  const handleNewSession = useCallback(async () => {
    if (sessionId) {
      try {
        await fetch(`/api/sessions/${sessionId}`, { method: 'DELETE' });
      } catch {
        /* best-effort; remount proceeds regardless */
      }
    }
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      try {
        const target = `/${window.location.search}${window.location.hash}`;
        window.history.replaceState(null, '', target);
      } catch {
        /* ignore — best-effort URL cleanup */
      }
    }
    onNewSession();
  }, [sessionId, onNewSession]);

  const error = sseError ?? state.lastError;

  // VIB-117 + VIB-130: show a "thinking" indicator while a turn is in
  // flight AND the current run has not yet produced any assistant content
  // (text, thinking, or tool call). The reducer flips
  // `currentRunHasContent` on the FIRST assistant content event of the
  // current run and resets it on every real `RunStarted`, so this works
  // correctly across multi-turn conversations — turn 2's indicator does
  // not get suppressed by turn 1's leftover assistant message at the
  // tail of `state.messages` (the original VIB-117 predicate had that
  // bug; see VIB-130).
  const showThinking = state.isRunning && !state.currentRunHasContent;

  // VIB-149 — derived execution status. `error` wins (sticky banner),
  // then `running`, then `idle`. `queued` and `awaiting-approval` are
  // reserved for v0.2 — passing `override` here is how the v0.2 callers
  // will exercise them once they're wired.
  const execStatus = deriveExecutionStatus({
    isRunning: state.isRunning,
    lastError: error,
  });

  // VIB-149 — `/dump` slash command emits a JSON snapshot of the current
  // session state for diagnostic copy/paste. We choose `console.log` +
  // clipboard write rather than mutating the message log because v0.1
  // is single-session and writing into the agent's transcript would
  // poison its context for the next turn. Falls back to console when
  // clipboard write fails (e.g., insecure context, no permission).
  const dumpSession = useCallback(() => {
    if (typeof window === 'undefined') return;
    const snapshot = {
      session_id: sessionId,
      cwd: activeSessionCwd ?? cwd,
      timestamp: new Date().toISOString(),
      messages: state.messages,
      runtime: { model, effort },
      contextUsage: state.contextUsage,
    };
    const text = JSON.stringify(snapshot, null, 2);
    console.log('[agent-shell] session dump:', snapshot);
    if (window.navigator?.clipboard?.writeText) {
      void window.navigator.clipboard.writeText(text).catch(() => {
        /* clipboard write blocked — console log is the fallback record */
      });
    }
  }, [
    sessionId,
    activeSessionCwd,
    cwd,
    state.messages,
    state.contextUsage,
    model,
    effort,
  ]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <VkLiveProvider value={{ vkLive, respondToApproval }}>
      <ComposerPrimitive.Unstable_TriggerPopoverRoot>
        <main className="shell">
          <header className="shell-header">
            <h1 className="shell-title">agent-shell</h1>
            <div className="shell-session">
              session: <code>{sessionId ?? '(creating…)'}</code>
              <ExecutionStatusBadge
                status={execStatus}
                className="shell-exec-badge"
              />
            </div>
            <ContextUsageGauge
              info={state.contextUsage}
              className="shell-context-gauge"
            />
            <SessionPicker currentSessionId={sessionId} />
            <SettingsTrigger />
          </header>
          {readOnly && <ReadOnlyBanner />}
          {vkLive && <VkLiveBanner />}
          <VkApprovalsList
            approvals={vkPendingApprovals}
            onRespond={respondToApproval}
          />
          <CwdBanner
            cwd={cwd}
            activeSessionCwd={activeSessionCwd}
            cwdMissing={cwdMissing}
            onSubmit={setCwd}
            error={sseError}
          />
          <RuntimeSelectorBanner
            model={model}
            effort={effort}
            onModelChange={setModel}
            onEffortChange={setEffort}
          />

          <MessageList />
          {/* VIB-175 — shell-footer wraps the composer area so it can be
           * position:sticky on mobile (≤767px) keeping the input always
           * accessible above the virtual keyboard / bottom of viewport. */}
          <div className="shell-footer">
            <ThinkingIndicator visible={showThinking} />
            <PendingBanner
              pending={state.pendingMessages}
              onCancel={cancelPending}
            />
            <Composer
              isRunning={state.isRunning}
              sessionReady={!!sessionId}
              cwdMissing={cwdMissing}
              error={error}
              onNewSession={handleNewSession}
              onSendPending={submitPending}
              onDumpSession={dumpSession}
              readOnly={readOnly}
            />
          </div>
        </main>
      </ComposerPrimitive.Unstable_TriggerPopoverRoot>
      </VkLiveProvider>
    </AssistantRuntimeProvider>
  );
}

// VIB-174 — banner shown when the bound session is a VK live co-drive.
// Distinct from `ReadOnlyBanner` (VIB-159) because live mode keeps the
// composer enabled — the user can submit a follow-up turn which the
// agent-shell server proxies to VK's REST. Surfaced inline so the user
// has a clear "I'm steering a VK session, not a native one" indicator.
function VkLiveBanner() {
  return (
    <div
      className="vk-live-banner"
      data-testid="vk-live-banner"
      role="status"
      aria-live="polite"
    >
      <span className="vk-live-banner-icon" aria-hidden="true">
        🔗
      </span>
      <span className="vk-live-banner-text">
        <strong>Live VK session</strong>
        {' — '}consuming VK&apos;s execution stream. Follow-up turns route
        through VK.
      </span>
    </div>
  );
}

// VIB-174 — inline list of pending VK approval cards. Each card surfaces
// the tool name + age + Approve / Deny buttons. Rendered above the cwd
// banner so it's visually prominent. Empty list → no DOM (zero
// layout cost).
function VkApprovalsList({
  approvals,
  onRespond,
}: {
  approvals: readonly VkApprovalRequest[];
  onRespond: (
    approvalId: string,
    outcome: VkApprovalOutcome,
    executionProcessId: string,
  ) => void | Promise<void>;
}) {
  if (approvals.length === 0) return null;
  return (
    <div
      className="vk-approvals-list"
      data-testid="vk-approvals-list"
      data-approval-count={approvals.length}
      role="region"
      aria-label="VK approvals"
    >
      {approvals.map((a) => (
        <div
          key={a.id}
          className="vk-approval-card"
          data-testid="vk-approval-card"
          data-approval-id={a.id}
        >
          <div className="vk-approval-card-header">
            <span className="vk-approval-card-tool">{a.tool_name}</span>
            <span className="vk-approval-card-meta">
              awaiting approval
            </span>
          </div>
          <div className="vk-approval-card-actions">
            <button
              type="button"
              className="vk-approval-btn vk-approval-btn-approve"
              onClick={() =>
                void onRespond(a.id, { status: 'approved' }, a.execution_process_id)
              }
              data-testid="vk-approval-approve"
            >
              Approve
            </button>
            <button
              type="button"
              className="vk-approval-btn vk-approval-btn-deny"
              onClick={() =>
                void onRespond(
                  a.id,
                  { status: 'denied' },
                  a.execution_process_id,
                )
              }
              data-testid="vk-approval-deny"
            >
              Deny
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

// VIB-159 — read-only history banner. Rendered above the cwd banner when
// the bound session resolved with `source: 'vk'`. The composer also
// renders disabled in this mode (`readOnly` is forwarded). Pure-CSS
// styling lives alongside the existing banner classes; we lean on the
// generic `cwd-banner` selector for layout parity.
function ReadOnlyBanner() {
  return (
    <div
      className="readonly-banner"
      data-testid="readonly-banner"
      role="status"
      aria-live="polite"
    >
      <span className="readonly-banner-icon" aria-hidden="true">
        📁
      </span>
      <span className="readonly-banner-text">
        <strong>Read-only VK session</strong>
        {' — '}replay only. New messages are disabled because this session
        was imported from a Vibe Kanban install.
      </span>
    </div>
  );
}

// VIB-151 — soft mid-turn interrupt pending banner. Renders between the
// thinking indicator and the composer. One row per buffered message
// (FIFO from `state.pendingMessages`); each row carries the message
// preview and a Cancel button that DELETE-s the entry from the server
// queue. The server is the source of truth — the row disappears when
// `MidTurnCanceled` (cancel path) or `MidTurnDelivered` (boundary drain
// path) lands on SSE; we do NOT optimistically remove client-side. Empty
// pending → renders nothing (zero-height) so the layout doesn't shift
// for normal idle/running flows.
//
// Heading text: "Pending — will deliver at next turn boundary" — matches
// the C3 §3 Model B contract surfaced to the user. The hint reminds them
// that drain happens at turn end (not tool-call boundary; that's VIB-48
// v0.2).
function PendingBanner({
  pending,
  onCancel,
}: {
  pending: readonly { id: string; text: string; ts: number }[];
  onCancel: (pendingId: string) => void | Promise<void>;
}) {
  if (pending.length === 0) {
    return (
      <div
        className="pending-banner pending-banner-empty"
        data-testid="pending-banner"
        data-pending-count="0"
        aria-hidden="true"
      />
    );
  }
  return (
    <div
      className="pending-banner"
      data-testid="pending-banner"
      data-pending-count={pending.length}
      role="status"
      aria-live="polite"
    >
      <div className="pending-banner-header">
        <span className="pending-banner-title">
          Pending — will deliver at next turn boundary
        </span>
        <span className="pending-banner-count">({pending.length})</span>
      </div>
      <ul className="pending-banner-list">
        {pending.map((p) => (
          <li
            key={p.id}
            className="pending-banner-row"
            data-testid="pending-row"
            data-pending-id={p.id}
          >
            <span className="pending-banner-text">{p.text}</span>
            <button
              type="button"
              className="pending-banner-cancel"
              onClick={() => void onCancel(p.id)}
              data-testid="pending-cancel"
              aria-label="Cancel pending message"
              title="Remove from queue (no message will be delivered)"
            >
              Cancel
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Inline activity indicator rendered between the message list and the
// composer. Kept as a small status row (not a chat bubble) so it doesn't
// duplicate assistant-ui's `__optimistic__` placeholder bubble (per the
// VIB-105 carry-forward note in the dispatch). Dots animate via CSS;
// `aria-live="polite"` lets screen readers announce the state once.
function ThinkingIndicator({ visible }: { visible: boolean }) {
  return (
    <div
      className={`thinking-indicator${visible ? ' visible' : ''}`}
      data-testid="thinking-indicator"
      data-visible={visible}
      aria-live="polite"
      aria-hidden={!visible}
    >
      {visible && (
        <>
          <span className="thinking-indicator-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="thinking-indicator-label">Agent is thinking…</span>
        </>
      )}
    </div>
  );
}

// Always-rendered banner. Two modes:
//   1. Compact (default when `cwd` is set): shows the current cwd as a
//      one-row summary with a Change button that switches to edit mode.
//      This satisfies VIB-131 — returning users (with localStorage / env /
//      URL cwd) can SEE and CHANGE the cwd. Pre-VIB-131 the banner only
//      rendered when `cwdMissing` was true, so once a cwd was resolved
//      there was no UI affordance to change it short of clearing
//      localStorage by hand.
//   2. Edit (default when `cwdMissing`, or after Change is clicked):
//      shows the input + "Use this cwd" button. Submit persists via
//      `setCwd` (writes localStorage, updates resolved cwd state).
//
// When the user changes the cwd while a session already exists, the new
// value is saved but does NOT restart the session — the running session
// is bound to the old cwd. The hint in edit mode tells the user to click
// "New session" to apply, mirroring the existing session-create wiring.
//
// Edit mode auto-engages when `cwdMissing` flips true mid-session (e.g.
// the server rejects a cwd with HTTP 400 and the hook clears it). This
// means a returning user whose stored cwd is now invalid sees the input
// without having to click anything.
function CwdBanner({
  cwd,
  activeSessionCwd,
  cwdMissing,
  onSubmit,
  error,
}: {
  cwd: string | undefined;
  activeSessionCwd: string | undefined;
  cwdMissing: boolean;
  onSubmit: (cwd: string) => void;
  error: string | undefined;
}) {
  // `userOpenedEdit` tracks whether the user explicitly asked to edit
  // (Change clicked). Effective edit mode is derived: cwdMissing OR
  // userOpenedEdit. Deriving — rather than syncing via useEffect — keeps
  // the banner in lockstep with the hook's `cwdMissing` flag without
  // tripping `react-hooks/set-state-in-effect` (the project enforces
  // this rule strictly; see useAgentShellRuntime's restorePhase init).
  const [userOpenedEdit, setUserOpenedEdit] = useState(false);
  const editing = cwdMissing || userOpenedEdit;
  // Pre-fill the input with the current value when entering edit mode so
  // "Change" is a tweak, not a fresh start.
  const [value, setValue] = useState(cwd ?? '');

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    // Leave the input populated so a server-side rejection (which flips
    // cwdMissing back to true in the hook) shows the user what they last
    // tried. When the cwd was already set (changing, not setting initial),
    // close the user-opened edit state so the banner collapses back to
    // compact mode. The compact branch will display `activeSessionCwd`
    // (unchanged by Save — the running session is still bound to it)
    // alongside a pending-cwd hint pointing at the saved value, so the
    // semantics stay honest after the collapse: the row reads as the
    // active session's cwd plus an explicit "next: <saved>" badge. If
    // the server rejects, cwdMissing flips true and the derived
    // `editing` stays true regardless of userOpenedEdit, so the input
    // re-appears without any further wiring on this side.
    if (!cwdMissing) {
      setUserOpenedEdit(false);
    }
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  };

  // Compact mode — current cwd + Change button. Only rendered when a cwd
  // is resolved AND the derived `editing` is false (i.e. cwd not missing
  // AND user hasn't clicked Change).
  //
  // VIB-131 review fix: the displayed value is the *active* session cwd
  // (what the running session was created/restored with), NOT the saved
  // value in the resolution chain. They diverge when the user clicks
  // Save in change-mode — `cwd` immediately reflects the new saved
  // value but the running session is still bound to the old cwd until
  // "New session" remounts. Pre-fix the compact label silently lied
  // about which cwd was active; we now show the truth + an explicit
  // pending hint when a saved-but-not-yet-applied value exists.
  //
  // Fallback: if no session has been created yet (transient mount
  // window), display the resolved `cwd` — that's the value the
  // upcoming POST will use, so it's accurate for that brief window.
  const displayCwd = activeSessionCwd ?? cwd;
  const pendingCwd =
    activeSessionCwd && cwd && cwd !== activeSessionCwd ? cwd : undefined;
  if (!editing && displayCwd) {
    return (
      <div
        className="cwd-banner cwd-banner-compact"
        data-testid="cwd-banner"
        data-mode="compact"
      >
        <span className="cwd-banner-label">cwd:</span>
        <code
          className="cwd-banner-value"
          data-testid="cwd-banner-current"
        >
          {displayCwd}
        </code>
        <button
          type="button"
          className="cwd-banner-change-btn"
          onClick={() => {
            // Pre-fill the input with the *saved* cwd (which equals the
            // active session cwd in steady state, or the just-saved
            // pending value if one exists) so a follow-up edit starts
            // from the user's last intent rather than reverting it.
            setValue(cwd ?? displayCwd);
            setUserOpenedEdit(true);
          }}
          data-testid="cwd-banner-change"
        >
          Change
        </button>
        {pendingCwd && (
          <span
            className="cwd-banner-pending"
            data-testid="cwd-banner-pending"
          >
            next: <code>{pendingCwd}</code> — click{' '}
            <strong>New session</strong> to apply
          </span>
        )}
      </div>
    );
  }

  // Edit mode — full input UI. Used for both "no cwd yet" (cwdMissing)
  // and "user clicked Change" (cwd set, editing toggled true) cases.
  const canCancel = !cwdMissing && !!cwd;
  return (
    <div
      className="cwd-banner"
      data-testid="cwd-banner"
      data-mode="edit"
    >
      <p className="cwd-banner-prompt">
        {cwdMissing
          ? 'Set a working directory to start a session:'
          : 'Change the working directory:'}
      </p>
      <div className="cwd-banner-row">
        <input
          className="cwd-banner-input"
          type="text"
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder="/absolute/path"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Working directory"
        />
        <button
          type="button"
          className="cwd-banner-btn"
          onClick={submit}
          disabled={!value.trim()}
        >
          {cwdMissing ? 'Use this cwd' : 'Save'}
        </button>
        {canCancel && (
          <button
            type="button"
            className="cwd-banner-cancel-btn"
            onClick={() => {
              setValue(cwd);
              setUserOpenedEdit(false);
            }}
            data-testid="cwd-banner-cancel"
          >
            Cancel
          </button>
        )}
      </div>
      {error && <p className="cwd-banner-error err">{error}</p>}
      <p className="cwd-banner-hint">
        {cwdMissing ? (
          <>
            Or pass <code>?cwd=/absolute/path</code> in the URL, or set{' '}
            <code>VITE_AGENT_SHELL_CWD</code> before <code>bun run dev</code>
            . The value is saved in <code>localStorage</code> for next
            time.
          </>
        ) : (
          <>
            Saved values apply on the next session. Click{' '}
            <strong>New session</strong> below to use the updated cwd.
          </>
        )}
      </p>
    </div>
  );
}

// VIB-136 — model + reasoning-effort selectors. Rendered inline in the
// banner area below `CwdBanner`. Both selections are persisted to
// localStorage on change (see `setModel` / `setEffort` in `AppShell`)
// and forwarded with each `POST /messages` body via the runtime
// hook's overrides ref. Changes apply on the *next* turn — the
// running spawn keeps its original args, mirroring the cwd banner's
// "applies on next session" semantics.
//
// Round-1 review fix: `undefined` is a first-class state. The DOM
// `<select>` carries `''` (empty string) as the sentinel for the
// "Default (env)" option; the change handler maps `''` → `undefined`
// so untouched (or explicitly-default) sessions don't override env.
const DEFAULT_OPTION_VALUE = '';

function RuntimeSelectorBanner({
  model,
  effort,
  onModelChange,
  onEffortChange,
}: {
  model: string | undefined;
  effort: string | undefined;
  onModelChange: (v: string | undefined) => void;
  onEffortChange: (v: string | undefined) => void;
}) {
  const handleChange = (
    cb: (v: string | undefined) => void,
  ): ChangeEventHandler<HTMLSelectElement> => (e) => {
    const v = e.target.value;
    cb(v === DEFAULT_OPTION_VALUE ? undefined : v);
  };
  return (
    <div
      className="runtime-banner"
      data-testid="runtime-banner"
    >
      <label className="runtime-banner-field">
        <span className="runtime-banner-label">model</span>
        <select
          className="runtime-banner-select"
          value={model ?? DEFAULT_OPTION_VALUE}
          onChange={handleChange(onModelChange)}
          data-testid="runtime-banner-model"
        >
          <option value={DEFAULT_OPTION_VALUE}>Default (env)</option>
          {MODEL_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <label className="runtime-banner-field">
        <span className="runtime-banner-label">effort</span>
        <select
          className="runtime-banner-select"
          value={effort ?? DEFAULT_OPTION_VALUE}
          onChange={handleChange(onEffortChange)}
          data-testid="runtime-banner-effort"
        >
          <option value={DEFAULT_OPTION_VALUE}>Default (env)</option>
          {EFFORT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <span className="runtime-banner-hint">applies on next turn</span>
    </div>
  );
}
