// App shell: header + <MessageList/> + <Composer/>. The whole shell is
// remounted on "New session" by bumping a key on <AppShell/>; the runtime
// hook re-creates a backend session on mount.

import {
  useCallback,
  useEffect,
  useState,
  type ChangeEventHandler,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useSettings } from "./runtime/settings.ts";
import { ComposerPrimitive } from "@assistant-ui/react";
import {
  AssistantRuntimeProvider,
  useAgentShellRuntime,
  type VkApprovalRequest,
  type VkApprovalOutcome,
} from "./runtime/useAgentShellRuntime.ts";
import {
  useExecutors,
  type Executor,
  type ExecutorName,
} from "./runtime/useExecutors.ts";
import { VkLiveProvider } from "./runtime/vkLiveContext.tsx";
import { MessageList } from "./components/MessageList";
import { Composer } from "./components/Composer";
import { SessionPicker } from "./components/SessionPicker";
import { SettingsTrigger } from "./components/SettingsTrigger";
import { ContextUsageGauge } from "./components/ContextUsageGauge";
import { ExecutionStatusBadge } from "./components/ExecutionStatusBadge";
import { deriveExecutionStatus } from "./components/executionStatus";
import type { ContextUsageInfo } from "./runtime/types.ts";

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
const MODEL_STORAGE_KEY = "agent-shell-model";
const EFFORT_STORAGE_KEY = "agent-shell-effort";
// VIB-197 — persisted executor choice. `undefined` means "fall back to
// the server's env default" (preserves the legacy
// `AGENT_SHELL_EXECUTOR=...` workflow for users who never open the
// picker). The POST `/api/sessions` body omits `executor` when the
// stored value is `undefined`, so the server resolves via env.
const EXECUTOR_STORAGE_KEY = "agent-shell-executor";
const KNOWN_EXECUTOR_NAMES: readonly ExecutorName[] = [
  "claude",
  "agy",
  "codex",
  "opencode",
];

// VIB-183 — compact-chrome expand/collapse preference. Defaults to
// collapsed so the header occupies <= 2 lines on first load (mobile
// 40-50% viewport regression). The toggle persists per-browser.
const CHROME_EXPANDED_STORAGE_KEY = "agent-shell-chrome-expanded";

// VIB-183 — per-tab banner dismissals. sessionStorage rather than
// localStorage because the banners are informational ("you are in
// read-only / live mode") and must re-appear on reload so the user
// rediscovers the affordance.
const READONLY_BANNER_DISMISSED_KEY = "agent-shell-banner-dismissed-readonly";
const VK_LIVE_BANNER_DISMISSED_KEY = "agent-shell-banner-dismissed-vk-live";

// VIB-197 — `MODEL_OPTIONS` removed (was the hardcoded Claude-only list
// flagged in memory:feedback_dynamic_model_discovery.md). Models now
// come from `GET /api/executors` per the active executor's runtime
// probe. The RuntimeSelectorBanner renders the dropdown from
// `executor.models[]`; missing/loading state hides the model selector
// to avoid a flash of stale labels.

const EFFORT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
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
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && allowed.includes(raw)) return raw;
  } catch {
    /* storage disabled — treat as no override */
  }
  return undefined;
}

// VIB-197 — read the stored executor choice without an allow-list check
// against the runtime registry (which hasn't loaded yet at mount time).
// We validate against the static `KNOWN_EXECUTOR_NAMES` set so a stale
// stored value from a future schema bump can't slip through; the
// runtime registry is consulted later when rendering the picker (a
// stored `codex` value before VIB-195 lands surfaces as a dimmed/
// disabled selection, which is the right UX).
function readStoredExecutor(): ExecutorName | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(EXECUTOR_STORAGE_KEY);
    if (raw && (KNOWN_EXECUTOR_NAMES as readonly string[]).includes(raw)) {
      return raw as ExecutorName;
    }
  } catch {
    /* storage disabled */
  }
  return undefined;
}

function readStoredFlag(key: string, storage: "local" | "session"): boolean {
  if (typeof window === "undefined") return false;
  try {
    const s = storage === "local" ? window.localStorage : window.sessionStorage;
    return s.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeStoredFlag(
  key: string,
  storage: "local" | "session",
  value: boolean,
): void {
  if (typeof window === "undefined") return;
  try {
    const s = storage === "local" ? window.localStorage : window.sessionStorage;
    if (value) s.setItem(key, "1");
    else s.removeItem(key);
  } catch {
    /* storage disabled — accept loss across reloads */
  }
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
  // VIB-197 — executor registry is fetched once on mount; available
  // models per executor come from this list. While loading, the model
  // dropdown is suppressed (no flash of an empty or stale dropdown).
  const { state: executorsState, executors } = useExecutors();

  // VIB-197 — persisted executor choice (or `undefined` = let the
  // server fall back to env). Validated against the static known-name
  // list; runtime support/installed filtering happens at render time
  // so a stored value for a not-yet-shipped executor still shows up
  // (dimmed) in the picker.
  const [executor, setExecutorState] = useState<ExecutorName | undefined>(
    () => readStoredExecutor(),
  );

  // VIB-197 — model state is unconstrained at load time (the registry
  // is async). We accept any stored string; if the chosen executor
  // doesn't expose that model id once the registry resolves, the
  // RuntimeSelectorBanner shows a "(unknown) — pick a model" hint and
  // POST /messages drops the override (server allow-list rejects it).
  const [model, setModelState] = useState<string | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    try {
      const raw = window.localStorage.getItem(MODEL_STORAGE_KEY);
      return raw && raw.length > 0 ? raw : undefined;
    } catch {
      return undefined;
    }
  });
  const [effort, setEffortState] = useState<string | undefined>(() =>
    readStoredOverride(
      EFFORT_STORAGE_KEY,
      EFFORT_OPTIONS.map((o) => o.value),
    ),
  );

  // VIB-183 — collapsible chrome state. Default: collapsed. Persisted in
  // localStorage so a user that prefers expanded keeps it across reloads.
  const [chromeExpanded, setChromeExpandedState] = useState<boolean>(() =>
    readStoredFlag(CHROME_EXPANDED_STORAGE_KEY, "local"),
  );
  const setChromeExpanded = useCallback((next: boolean) => {
    setChromeExpandedState(next);
    writeStoredFlag(CHROME_EXPANDED_STORAGE_KEY, "local", next);
  }, []);

  // VIB-183 — per-tab banner dismissals. sessionStorage so the banners
  // come back on reload (informational only, not destructive).
  const [readOnlyBannerDismissed, setReadOnlyBannerDismissedState] = useState(
    () => readStoredFlag(READONLY_BANNER_DISMISSED_KEY, "session"),
  );
  const [vkLiveBannerDismissed, setVkLiveBannerDismissedState] = useState(() =>
    readStoredFlag(VK_LIVE_BANNER_DISMISSED_KEY, "session"),
  );
  const dismissReadOnlyBanner = useCallback(() => {
    setReadOnlyBannerDismissedState(true);
    writeStoredFlag(READONLY_BANNER_DISMISSED_KEY, "session", true);
  }, []);
  const dismissVkLiveBanner = useCallback(() => {
    setVkLiveBannerDismissedState(true);
    writeStoredFlag(VK_LIVE_BANNER_DISMISSED_KEY, "session", true);
  }, []);

  // `next === undefined` is the explicit "Default (env)" choice. It
  // both clears state AND removes the stored value, so a subsequent
  // page reload also lands back on the env default.
  const setModel = useCallback((next: string | undefined) => {
    setModelState(next);
    if (typeof window === "undefined") return;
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
    if (typeof window === "undefined") return;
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
  // VIB-197 — executor setter. Persists to localStorage so the next
  // "New session" remount picks up the choice. Also clears any
  // stored model that doesn't belong to the new executor — without
  // this, a session created as `claude` with a Claude model id stored
  // would carry that id into a new `agy` session and the dropdown
  // would render in the "(unknown)" state on first paint until the
  // user picks a fresh model.
  const setExecutor = useCallback(
    (next: ExecutorName | undefined) => {
      setExecutorState(next);
      if (typeof window === "undefined") return;
      try {
        if (next === undefined) {
          window.localStorage.removeItem(EXECUTOR_STORAGE_KEY);
        } else {
          window.localStorage.setItem(EXECUTOR_STORAGE_KEY, next);
        }
        // Drop the stored model if it doesn't belong to the new
        // executor. The check uses the in-memory registry, which is
        // populated post-load — pre-load, we leave the value alone so
        // a refresh that races with a quick toggle doesn't lose state.
        if (next !== undefined && executorsState === "ready") {
          const target = executors.find((e) => e.name === next);
          const currentRaw =
            window.localStorage.getItem(MODEL_STORAGE_KEY) ?? undefined;
          if (
            target !== undefined &&
            currentRaw !== undefined &&
            !target.models.some((m) => m.id === currentRaw)
          ) {
            window.localStorage.removeItem(MODEL_STORAGE_KEY);
            setModelState(undefined);
          }
        }
      } catch {
        /* storage disabled */
      }
    },
    [executors, executorsState],
  );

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
  } = useAgentShellRuntime({ model, effort, executor });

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
        await fetch(`/api/sessions/${sessionId}`, { method: "DELETE" });
      } catch {
        /* best-effort; remount proceeds regardless */
      }
    }
    if (typeof window !== "undefined" && window.location.pathname !== "/") {
      try {
        const target = `/${window.location.search}${window.location.hash}`;
        window.history.replaceState(null, "", target);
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
    if (typeof window === "undefined") return;
    const snapshot = {
      session_id: sessionId,
      cwd: activeSessionCwd ?? cwd,
      timestamp: new Date().toISOString(),
      messages: state.messages,
      runtime: { model, effort },
      contextUsage: state.contextUsage,
    };
    const text = JSON.stringify(snapshot, null, 2);
    console.log("[agent-shell] session dump:", snapshot);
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

  // VIB-183 — when the cwd banner needs the user's attention
  // (`cwdMissing`), force the chrome open so the input is reachable
  // without a separate click. Derived rather than syncing via
  // `useEffect`: the project enforces `react-hooks/set-state-in-effect`
  // strictly, and the chrome's expanded state has no external
  // subscriber that would need a discrete write. The user's stored
  // preference is preserved untouched — once the cwd resolves,
  // `cwdMissing` flips false and the chrome returns to whatever the
  // user had stored.
  const expanded = chromeExpanded || cwdMissing;

  // Conditional banner summary shown on line 2 of the compact chrome
  // when ReadOnly or VkLive is active AND the user hasn't dismissed it.
  // Approvals (VkApprovalsList) are NOT dismissible — they are
  // action-required, not informational.
  const showReadOnlyBanner = readOnly && !readOnlyBannerDismissed;
  const showVkLiveBanner = vkLive && !vkLiveBannerDismissed;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <VkLiveProvider value={{ vkLive, respondToApproval }}>
        <ComposerPrimitive.Unstable_TriggerPopoverRoot>
          <main className="shell">
            <ChromeBar
              sessionId={sessionId}
              execStatus={execStatus}
              contextUsage={state.contextUsage}
              expanded={expanded}
              canCollapse={!cwdMissing}
              onToggleExpanded={() => setChromeExpanded(!chromeExpanded)}
              showReadOnlyBanner={showReadOnlyBanner}
              showVkLiveBanner={showVkLiveBanner}
              onDismissReadOnly={dismissReadOnlyBanner}
              onDismissVkLive={dismissVkLiveBanner}
              // VIB-197 — surface the active session's executor as a
              // small badge in the header. Reads the user's pending
              // selection (`executor`) which mirrors the bound
              // session's executor once acquired. The badge is
              // informational only — clicking it doesn't open a mid-
              // session switch (deferred per spike-executor-picker).
              executor={executor}
              executors={executors}
            />
            {expanded && (
              <div
                id="shell-chrome-expanded"
                className="shell-chrome-expanded"
                data-testid="shell-chrome-expanded"
              >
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
                  executors={executors}
                  executorsState={executorsState}
                  executor={executor}
                  model={model}
                  effort={effort}
                  onExecutorChange={setExecutor}
                  onModelChange={setModel}
                  onEffortChange={setEffort}
                />
              </div>
            )}
            {/* VkApprovalsList is action-required so it must remain visible
              even when the chrome is collapsed. The expanded branch above
              skips rendering it (de-duped) when expanded === true. */}
            {!expanded && (
              <VkApprovalsList
                approvals={vkPendingApprovals}
                onRespond={respondToApproval}
              />
            )}

            <MessageList />
            {/* VIB-175 — shell-footer wraps the composer area so it can be
             * position:sticky on mobile (≤767px) keeping the input always
             * accessible above the virtual keyboard / bottom of viewport.
             * VIB-183 — the compact FooterStatus row (thinking + collapsed
             * pending banner) is also part of the sticky footer cluster. */}
            <div className="shell-footer">
              <FooterStatus
                showThinking={showThinking}
                pending={state.pendingMessages}
                onCancelPending={cancelPending}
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

// VIB-183 — compact sticky chrome bar. Line 1 (always visible): title,
// exec status badge, context gauge, expand toggle, Sessions, Settings.
// Line 2 (conditional): one-line ReadOnly / VkLive summary with dismiss
// affordance.
//
// The `.shell-session` element (which existing E2E specs treat as the
// session-ready probe via `.shell-session code`) is preserved INSIDE
// line 1 in a visually compact form. The session UUID truncates at the
// inline boundary so it doesn't push the row past two lines on mobile;
// the full id is available as the element's `title` for tooltip access.
//
// `aria-expanded` on the toggle is the load-bearing a11y attribute; the
// `data-testid="chrome-expand-toggle"` is the E2E hook for "expand chrome
// before interacting with the cwd/runtime banners".
function ChromeBar({
  sessionId,
  execStatus,
  contextUsage,
  expanded,
  canCollapse,
  onToggleExpanded,
  showReadOnlyBanner,
  showVkLiveBanner,
  onDismissReadOnly,
  onDismissVkLive,
  executor,
  executors,
}: {
  sessionId: string | undefined;
  execStatus: ReturnType<typeof deriveExecutionStatus>;
  contextUsage: ContextUsageInfo | undefined;
  expanded: boolean;
  canCollapse: boolean;
  onToggleExpanded: () => void;
  showReadOnlyBanner: boolean;
  showVkLiveBanner: boolean;
  onDismissReadOnly: () => void;
  onDismissVkLive: () => void;
  // VIB-197 — executor info for the header badge. `executor === undefined`
  // means "let server pick from env"; we still render the badge as
  // `(default)` so the header signals the picker exists. `executors[]`
  // gives us the human-readable label for the chosen exec.
  executor: ExecutorName | undefined;
  executors: Executor[];
}) {
  const executorLabel =
    executor === undefined
      ? "default"
      : (executors.find((e) => e.name === executor)?.label ?? executor);
  const showSecondLine = showReadOnlyBanner || showVkLiveBanner;
  return (
    <header
      className={`shell-header${expanded ? " is-expanded" : ""}`}
      data-testid="shell-header"
      data-expanded={expanded ? "true" : "false"}
    >
      <div className="shell-header-row" data-testid="shell-header-row">
        <h1 className="shell-title">agent-shell</h1>
        <span className="shell-session" data-testid="shell-session">
          <span className="shell-session-label" aria-hidden="true">
            session:{" "}
          </span>
          <code title={sessionId ?? "(creating…)"}>
            {sessionId ?? "(creating…)"}
          </code>
        </span>
        <ExecutionStatusBadge
          status={execStatus}
          className="shell-exec-badge"
        />
        {/* VIB-197 — executor badge. Read-only in v1: it surfaces which
            CLI the active session is bound to, but does NOT open a
            mid-session switch (deferred per spike-executor-picker.md).
            The picker for the next session is in the expanded chrome's
            RuntimeSelectorBanner. */}
        <span
          className="shell-executor-badge"
          data-testid="shell-executor-badge"
          data-executor={executor ?? "default"}
          title={`Executor: ${executorLabel}`}
        >
          {executorLabel}
        </span>
        <ContextUsageGauge
          info={contextUsage}
          className="shell-context-gauge"
        />
        <button
          type="button"
          className="chrome-expand-toggle"
          onClick={() => {
            // VIB-183 round 1 review fix — when forced-open
            // (`canCollapse` is false because `cwdMissing` is true) the
            // toggle is a no-op. Pre-fix the onClick still ran and
            // flipped the persisted `chromeExpanded` preference in
            // localStorage; the UI stayed open (derived
            // `expanded = chromeExpanded || cwdMissing` masked it),
            // but the now-flipped preference applied silently once
            // `cwdMissing` cleared. Hard-guard the handler so the
            // locked-open state can't rewrite the user's preference.
            if (!canCollapse && expanded) return;
            onToggleExpanded();
          }}
          aria-expanded={expanded}
          aria-controls="shell-chrome-expanded"
          aria-label={expanded ? "Collapse chrome" : "Expand chrome"}
          title={
            expanded ? "Collapse session details" : "Expand session details"
          }
          data-testid="chrome-expand-toggle"
          // When `canCollapse` is false the chrome is forced-open (e.g.
          // cwd missing); disable the collapse-direction click rather
          // than hiding the affordance so the user understands the
          // toggle is intentionally locked open. The onClick handler
          // above also no-ops in this state (defense in depth).
          aria-disabled={!canCollapse && expanded ? "true" : undefined}
        >
          <span className="chrome-expand-toggle-glyph" aria-hidden="true">
            {expanded ? "⌃" : "⌄"}
          </span>
        </button>
        <SessionPicker currentSessionId={sessionId} />
        <SettingsTrigger />
      </div>
      {showSecondLine && (
        <div
          className="shell-header-banners"
          data-testid="shell-header-banners"
        >
          {showReadOnlyBanner && (
            <CompactBanner
              testId="readonly-banner"
              variant="readonly"
              icon="📁"
              label="Read-only VK replay"
              onDismiss={onDismissReadOnly}
            />
          )}
          {showVkLiveBanner && (
            <CompactBanner
              testId="vk-live-banner"
              variant="vk-live"
              icon="🔗"
              label="Live VK session"
              onDismiss={onDismissVkLive}
            />
          )}
        </div>
      )}
    </header>
  );
}

// VIB-183 — one-row banner summary. Used by both ReadOnly + VkLive modes
// in the compact chrome. The dismiss button writes to sessionStorage so
// the banner stays gone for this tab only and re-appears on reload.
function CompactBanner({
  testId,
  variant,
  icon,
  label,
  onDismiss,
}: {
  testId: string;
  variant: "readonly" | "vk-live";
  icon: string;
  label: string;
  onDismiss: () => void;
}) {
  return (
    <div
      className={`compact-banner compact-banner-${variant}`}
      data-testid={testId}
      role="status"
      aria-live="polite"
    >
      <span className="compact-banner-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="compact-banner-label">{label}</span>
      <button
        type="button"
        className="compact-banner-dismiss"
        onClick={onDismiss}
        aria-label={`Dismiss ${label} banner`}
        title="Dismiss"
        data-testid={`${testId}-dismiss`}
      >
        ✕
      </button>
    </div>
  );
}

// VIB-183 — compact footer status row that sits ABOVE the composer. Two
// branches:
//
//   1. `showThinking && pending.length === 0` → "⏳ Thinking…" indicator
//      (preserves the `thinking-indicator` testid + `data-visible` semantics
//      relied on by existing E2E specs).
//
//   2. `pending.length > 0` → "N pending — tap to expand" with the full
//      PendingBanner revealed below when the user taps. The bottom-up
//      reveal keeps the composer in view while showing the queued rows.
//      Each row's Cancel button still triggers `onCancelPending(id)`; the
//      `pending-banner` / `pending-row` / `pending-cancel` testids are
//      preserved so existing specs only need to call `expandPending()`
//      before asserting on row contents.
//
//   3. Neither → an aria-hidden zero-height placeholder so layout doesn't
//      shift when the indicator first appears (matches the pre-VIB-183
//      ThinkingIndicator behavior).
function FooterStatus({
  showThinking,
  pending,
  onCancelPending,
}: {
  showThinking: boolean;
  pending: readonly { id: string; text: string; ts: number }[];
  onCancelPending: (pendingId: string) => void | Promise<void>;
}) {
  const hasPending = pending.length > 0;
  // VIB-183 round 1 review fix — key-remount the PendingBanner across
  // empty ↔ non-empty transitions so its internal `expanded` state
  // resets to collapsed at every new burst. The key flips from "empty"
  // → "burst" when the queue fills (remount → default collapsed) and
  // from "burst" → "empty" when it drains; mid-burst row add/cancel
  // doesn't flip the key, so user-driven expanded state is preserved
  // within a burst.
  const burstKey = hasPending ? "burst" : "empty";
  return (
    <div className="footer-status" data-testid="footer-status">
      {/* Thinking indicator — always rendered so the existing
          `getByTestId('thinking-indicator')` + `data-visible` probe in
          activity-indicator.spec.ts continues to work. The visual
          height collapses to zero when not visible. */}
      <ThinkingIndicator visible={showThinking && !hasPending} />
      {/* PendingBanner — kept in DOM with a zero-height empty mode so
          existing specs that probe `data-pending-count` (and treat the
          banner as always-present) keep working. The collapsed→expanded
          interaction inside the banner is independent of this. */}
      <PendingBanner
        key={burstKey}
        pending={pending}
        onCancel={onCancelPending}
      />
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
            <span className="vk-approval-card-meta">awaiting approval</span>
          </div>
          <div className="vk-approval-card-actions">
            <button
              type="button"
              className="vk-approval-btn vk-approval-btn-approve"
              onClick={() =>
                void onRespond(
                  a.id,
                  { status: "approved" },
                  a.execution_process_id,
                )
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
                  { status: "denied" },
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

// VIB-151 + VIB-183 — mid-turn pending banner. Pre-VIB-183 this rendered
// the full row list whenever pending was non-empty, eating composer
// real-estate. Post-VIB-183 it ships a collapsed header showing the
// count + a tap-to-expand affordance; the row list (one row per
// buffered message with a per-row Cancel button) is revealed on tap.
//
// Heading text: "Pending — will deliver at next turn boundary" — matches
// the C3 §3 Model B contract surfaced to the user. The hint reminds them
// that drain happens at turn end.
//
// The `pending-banner` / `pending-row` / `pending-cancel` testids are
// preserved so existing E2E specs only need to call the new
// `pending-banner-expand` toggle before asserting on row contents.
function PendingBanner({
  pending,
  onCancel,
}: {
  pending: readonly { id: string; text: string; ts: number }[];
  onCancel: (pendingId: string) => void | Promise<void>;
}) {
  // VIB-183 round 1 review fix — `expanded` lives INSIDE PendingBanner
  // (not in FooterStatus) so a `key` change at the call site naturally
  // resets it to `false` between bursts. Pre-fix the state was lifted
  // to FooterStatus and survived queue drains: if the user expanded
  // burst 1, then it drained, the next burst opened expanded immediately
  // — violating the "collapsed by default" contract.
  const [expanded, setExpanded] = useState(false);
  // VIB-183 — when the queue is empty the banner renders an aria-hidden
  // zero-height placeholder. Keeping it in the DOM lets existing E2E
  // specs probe `data-pending-count` without first having to assert
  // banner visibility. When the queue fills, the header surfaces and
  // the user can tap to reveal the row list.
  if (pending.length === 0) {
    return (
      <div
        className="pending-banner pending-banner-empty"
        data-testid="pending-banner"
        data-pending-count="0"
        data-expanded="false"
        aria-hidden="true"
      />
    );
  }
  return (
    <div
      className={`pending-banner${expanded ? " pending-banner-expanded" : ""}`}
      data-testid="pending-banner"
      data-pending-count={pending.length}
      data-expanded={expanded ? "true" : "false"}
      role="status"
      aria-live="polite"
    >
      <button
        type="button"
        className="pending-banner-header"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-controls="pending-banner-list"
        data-testid="pending-banner-expand"
      >
        <span className="pending-banner-title">
          {pending.length} pending{" "}
          <span className="pending-banner-hint">
            — {expanded ? "tap to collapse" : "tap to expand"}
          </span>
        </span>
      </button>
      {expanded && (
        <ul id="pending-banner-list" className="pending-banner-list">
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
      )}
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
      className={`thinking-indicator${visible ? " visible" : ""}`}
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
  const [value, setValue] = useState(cwd ?? "");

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
    if (e.key === "Enter") {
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
        <code className="cwd-banner-value" data-testid="cwd-banner-current">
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
          <span className="cwd-banner-pending" data-testid="cwd-banner-pending">
            next: <code>{pendingCwd}</code> — click <strong>New session</strong>{" "}
            to apply
          </span>
        )}
      </div>
    );
  }

  // Edit mode — full input UI. Used for both "no cwd yet" (cwdMissing)
  // and "user clicked Change" (cwd set, editing toggled true) cases.
  const canCancel = !cwdMissing && !!cwd;
  return (
    <div className="cwd-banner" data-testid="cwd-banner" data-mode="edit">
      <p className="cwd-banner-prompt">
        {cwdMissing
          ? "Set a working directory to start a session:"
          : "Change the working directory:"}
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
          {cwdMissing ? "Use this cwd" : "Save"}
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
            Or pass <code>?cwd=/absolute/path</code> in the URL, or set{" "}
            <code>VITE_AGENT_SHELL_CWD</code> before <code>bun run dev</code>.
            The value is saved in <code>localStorage</code> for next time.
          </>
        ) : (
          <>
            Saved values apply on the next session. Click{" "}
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
const DEFAULT_OPTION_VALUE = "";

function RuntimeSelectorBanner({
  executors,
  executorsState,
  executor,
  model,
  effort,
  onExecutorChange,
  onModelChange,
  onEffortChange,
}: {
  // VIB-197 — registry from useExecutors(). Used to derive the executor
  // dropdown options + the per-executor model list. Detected-but-not-
  // dispatchable rows (codex/opencode pre-VIB-195/196) appear with the
  // `disabled` attribute so the user sees them but can't pick them.
  executors: Executor[];
  executorsState: "loading" | "ready" | "error";
  executor: ExecutorName | undefined;
  model: string | undefined;
  effort: string | undefined;
  onExecutorChange: (v: ExecutorName | undefined) => void;
  onModelChange: (v: string | undefined) => void;
  onEffortChange: (v: string | undefined) => void;
}) {
  const handleChange =
    (
      cb: (v: string | undefined) => void,
    ): ChangeEventHandler<HTMLSelectElement> =>
    (e) => {
      const v = e.target.value;
      cb(v === DEFAULT_OPTION_VALUE ? undefined : v);
    };
  const handleExecutorChange: ChangeEventHandler<HTMLSelectElement> = (
    e,
  ) => {
    const v = e.target.value;
    if (v === DEFAULT_OPTION_VALUE) {
      onExecutorChange(undefined);
      return;
    }
    if ((KNOWN_EXECUTOR_NAMES as readonly string[]).includes(v)) {
      onExecutorChange(v as ExecutorName);
    }
  };
  // VIB-197 — derive the active executor entry (or undefined while the
  // registry is loading / errored / the chosen exec isn't known). The
  // model dropdown reads its options from this entry's `models[]`.
  const activeExecutor =
    executor !== undefined
      ? executors.find((e) => e.name === executor)
      : undefined;
  // Effort flag is Claude-only — show the dropdown only when the active
  // executor is `claude` (or no choice = "Default (env)" which may also
  // resolve to claude server-side). Other executors hide the row so the
  // UI doesn't suggest a knob that has no effect.
  const showEffort = executor === undefined || executor === "claude";
  // Surface a hint if the stored model id isn't in the active
  // executor's list (cross-executor leftover from a previous session).
  const modelInList =
    model === undefined ||
    activeExecutor === undefined ||
    activeExecutor.models.some((m) => m.id === model);
  return (
    <div className="runtime-banner" data-testid="runtime-banner">
      <label className="runtime-banner-field">
        <span className="runtime-banner-label">executor</span>
        <select
          className="runtime-banner-select"
          value={executor ?? DEFAULT_OPTION_VALUE}
          onChange={handleExecutorChange}
          data-testid="runtime-banner-executor"
          disabled={executorsState !== "ready"}
        >
          <option value={DEFAULT_OPTION_VALUE}>Default (env)</option>
          {executors.map((e) => {
            // Detected-but-unsupported (codex/opencode pre-adapter) AND
            // missing-binary rows both disable the option but stay
            // visible so the user can see "yes, the picker knows about
            // codex; no, it isn't usable yet here".
            const disabled = !e.installed || !e.supported;
            const suffix = !e.installed
              ? " (not installed)"
              : !e.supported
                ? " (coming soon)"
                : "";
            return (
              <option key={e.name} value={e.name} disabled={disabled}>
                {e.label}
                {suffix}
              </option>
            );
          })}
        </select>
      </label>
      <label className="runtime-banner-field">
        <span className="runtime-banner-label">model</span>
        <select
          className="runtime-banner-select"
          value={model ?? DEFAULT_OPTION_VALUE}
          onChange={handleChange(onModelChange)}
          data-testid="runtime-banner-model"
          disabled={
            executorsState !== "ready" ||
            (activeExecutor !== undefined && activeExecutor.models.length === 0)
          }
        >
          <option value={DEFAULT_OPTION_VALUE}>Default (env)</option>
          {activeExecutor !== undefined
            ? activeExecutor.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                </option>
              ))
            : // No executor chosen → show the union of all installed
              // executors' models so the user can pick a model directly
              // without flipping the executor selector first. The
              // server's allow-list rejects mismatched combinations.
              executors
                .filter((e) => e.installed && e.supported)
                .flatMap((e) =>
                  e.models.map((m) => (
                    <option key={`${e.name}::${m.id}`} value={m.id}>
                      {m.id}
                    </option>
                  )),
                )}
          {!modelInList && model !== undefined ? (
            <option value={model}>{model} (unknown — pick a model)</option>
          ) : null}
        </select>
      </label>
      {showEffort ? (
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
      ) : null}
      <span className="runtime-banner-hint">
        applies on next session (executor) / next turn (model, effort)
      </span>
    </div>
  );
}
