// `useAgentShellRuntime` — bridges the AG-UI SSE channel to assistant-ui's
// ExternalStoreRuntime. TD §6.1 + T4 spec.
//
// Lifecycle:
//   1. On mount: resolve `cwd` from (in order) `opts.cwd` prop →
//      `?cwd=<path>` URL query → persisted `localStorage['agent-shell.cwd']`
//      → `import.meta.env.VITE_AGENT_SHELL_CWD`. If none is available the
//      hook surfaces `cwdMissing: true` and the App renders an in-banner
//      input that calls `setCwd(value)` (VIB-111).
//   2. Open `EventSource('/api/sessions/:id/events')`. Each AG-UI event
//      arrives as a typed SSE message (event: <type>, data: <json>) and is
//      dispatched into the reducer.
//   3. `onNew(append)` → POST `/api/sessions/:id/messages` with the user
//      text. The backend emits the user's TextMessage triple via SSE before
//      returning 202, so the reducer is the single source of truth (no
//      double-push from the hook).
//   4. `onCancel` → POST `/api/sessions/:id/cancel`.
//
// SSE robustness (TD §6 + VIB-101 STORY-01 Scenario 5):
//   • EventSource auto-reconnects on transient network drops, but does not
//     reopen after `EventSource.close()` or after an explicit `error`
//     followed by close. We add an explicit reconnect with exponential
//     backoff (1s → 2s → 4s → … → 30s cap) and surface `error` state to
//     the caller while reconnecting.
//   • A `RunError { code: 'channel_lost' }` event from the backend means
//     the previous SSE channel was disconnected mid-turn (intentional
//     handover or transport drop). We treat it like any other RunError —
//     `lastError` flips, the banner can render. The 5s timeout clears it.
//
// Out of scope for T4:
//   • `setMessages` (branching / edit-and-rerun — TD-FOLLOWUP-2).
//   • Optimistic user-bubble insertion before the SSE round-trip lands.
//     The latency budget for the POC accepts this; T6 may revisit.
//   • Visual rendering of `data-thinking` / `data-tool-call` parts (T5).

import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { applyAgUiEvent, initialState } from "./reducer.ts";
import { groupAssistantParts } from "./groupParts.ts";
import { mergeAssistantToolBursts } from "./mergeToolBursts.ts";
import type {
  AgUiEvent,
  AgUiEventType,
  RuntimeState,
  ThreadMessage,
} from "./types.ts";

// Re-export for the App so `<AssistantRuntimeProvider>` consumers don't
// need to import from `@assistant-ui/react` directly.
export { AssistantRuntimeProvider };

export interface UseAgentShellRuntimeOpts {
  // If supplied, the hook reuses this session. Otherwise it creates one
  // on mount via POST /api/sessions { cwd }.
  sessionId?: string;
  // Hard-coded cwd override (wins over URL / localStorage / env). When
  // unset the hook resolves cwd from URL → localStorage → env, falling
  // back to `cwdMissing: true` if none of those are present.
  cwd?: string;
  // VIB-118: hint to restore an existing session by id (e.g. parsed from
  // `/sessions/<id>` URL path by the App). The hook GETs the session
  // first; on 200 it attaches without POSTing (avoids the StrictMode
  // 409 noise from VIB-109). On 404 it clears the URL and falls through
  // to the normal creation flow. When unset the hook reads the URL path
  // itself at mount time so callers don't have to opt in.
  initialSessionId?: string;
  // VIB-136 — per-turn overrides forwarded with each `POST /messages`
  // body. Allow-listed server-side; the route drops unknown values.
  // The hook reads these via a ref captured each render, so a change
  // to `model` / `effort` between turns is picked up by the next
  // `onNew` invocation without re-creating the assistant-ui runtime
  // (which would reset the message store).
  model?: string;
  effort?: string;
  // VIB-197 — per-session executor. Forwarded ONLY on session create
  // (POST /api/sessions); ignored once the session is acquired
  // because mid-session switching isn't supported in v1 (see
  // spike-executor-picker.md). `undefined` lets the server's env
  // fallback take over.
  executor?: string;
}

export interface UseAgentShellRuntimeResult {
  runtime: ReturnType<typeof useExternalStoreRuntime>;
  sessionId: string | undefined;
  // The current reducer state — exposed for T4 acceptance debugging
  // (T5 doesn't need this; assistant-ui's `<Thread/>` reads from the
  // runtime, not from this).
  state: RuntimeState;
  // SSE-level error string. Distinct from `state.lastError` (which is
  // `RunError.message` — turn-level). This one is set when the SSE
  // channel itself is broken (e.g., backend down).
  sseError: string | undefined;
  // True when no cwd is available from any source (prop / URL / localStorage
  // / env) AND the hook hasn't yet bound a session. The App uses this to
  // open the in-banner cwd input in edit mode (VIB-111).
  cwdMissing: boolean;
  // VIB-131 — the currently-resolved cwd (or `undefined` when missing).
  // Exposed so the banner can render in compact "current cwd + Change"
  // mode for returning users whose cwd was auto-resolved from URL /
  // localStorage / env. Without this the banner only ever appeared in
  // the cwdMissing branch and there was no UI affordance to change it.
  // This is the *saved* / *next-session* cwd — when the user changes it
  // mid-session via setCwd, this updates immediately even though the
  // running session is still bound to its original cwd.
  cwd: string | undefined;
  // VIB-131 — the cwd actually used when creating or restoring the
  // running session (`undefined` until a session exists). Distinct from
  // `cwd` so the banner can honestly display the active session's cwd
  // in compact mode, with a pending indicator when `cwd !==
  // activeSessionCwd` (i.e. user saved a new value but hasn't started
  // a fresh session yet). Without this distinction the compact label
  // `cwd: <path>` would lie after a save, displaying a value that won't
  // take effect until the next "New session" remount.
  activeSessionCwd: string | undefined;
  // Persist + apply a cwd from the in-banner input. Trims whitespace;
  // ignores empty strings. Triggers session creation on the next render.
  setCwd: (cwd: string) => void;
  // VIB-151 — submit a mid-turn message into the soft-interrupt buffer.
  // Returns when the server has acknowledged the enqueue (202). The
  // composer's Send button switches to this path automatically when
  // `state.isRunning` is true. Throws / surfaces via sseError on failure;
  // the buffered banner only appears once the `MidTurnPending` event
  // arrives on the SSE channel (server is authoritative).
  submitPending: (text: string) => Promise<void>;
  // VIB-151 — cancel a still-buffered pending entry before the boundary
  // drain. Idempotent — a 200 `{removed: false}` is treated as success.
  // The banner row is removed when `MidTurnCanceled` lands on SSE (server
  // is authoritative; no optimistic local removal in v0.1).
  cancelPending: (pendingId: string) => Promise<void>;
  // VIB-159 — true when the bound session resolved from VK's session
  // directory (`source: 'vk'` in GET /api/sessions/:id). The composer
  // renders read-only and the App shows a "Read-only VK session"
  // banner when this is set. POST /messages already 403s for VK ids
  // (VIB-137) so the disabled state is a UX affordance, not a
  // correctness gate. Defaults to `false` until the GET-restore
  // probe lands so a brief mount window doesn't disable a native
  // session.
  readOnly: boolean;
  // VIB-174 — true when the bound session is a VK session AND the
  // server's `GET /api/sessions/:id` advertised `vk_live_available`.
  // In this mode:
  //   - The SSE connect adds `?vk-live=true` so the server attaches
  //     `vk-live-consumer.ts` after replay completes.
  //   - The composer's onNew routes to `POST /api/vk-sessions/:id/follow-up`
  //     instead of `/messages` (a VK live session is NOT a native
  //     session and `/messages` would 403).
  //   - `readOnly` stays `false` so the composer is enabled.
  vkLive: boolean;
  // VIB-174 — pending VK approval requests, indexed by approval_id.
  // Surfaced from `Custom { name: 'vk_live_approval_pending' / 'vk_live_approvals_snapshot' }`
  // events emitted by the server's live consumer. The UI renders an
  // approval card per entry. Empty when no approvals are pending.
  vkPendingApprovals: VkApprovalRequest[];
  // VIB-174 — respond to a pending VK approval. POSTs to the proxy
  // route which forwards to VK's `POST /api/approvals/{id}/respond`.
  // The server is the source of truth — the card disappears when
  // `vk_live_approval_cleared` arrives on SSE.
  respondToApproval: (
    approvalId: string,
    outcome: VkApprovalOutcome,
    executionProcessId: string,
  ) => Promise<void>;
}

// VIB-174 — mirrored from VK's `crates/utils/src/approvals.rs`. We don't
// import the generated `shared/types.ts` here to keep the experiment
// self-contained (it lives under `experiments/`, separate workspace).
export interface VkApprovalRequest {
  id: string;
  tool_name: string;
  execution_process_id: string;
  created_at: string;
  timeout_at: string;
}

export type VkApprovalOutcome =
  | { status: "approved" }
  | { status: "denied"; reason?: string }
  | { status: "answered"; answers: { question: string; answer: string[] }[] };

const CWD_STORAGE_KEY = "agent-shell.cwd";

// VIB-118 — match a UUID in `/sessions/<uuid>` (with or without a trailing
// slash). Anything else (numeric, malformed, deeper path) is treated as a
// non-restore URL and the creation flow proceeds normally.
const SESSION_PATH_RE =
  /^\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readInitialSessionIdFromUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const m = SESSION_PATH_RE.exec(window.location.pathname);
  return m ? m[1] : undefined;
}

// VIB-174 — read `?vk-session=<uuid>` from the URL. Distinct from the
// `/sessions/<uuid>` path probe (VIB-118) so the user can bind to a VK
// session without colliding with native session id semantics. The value
// is a VK uuid (lowercase RFC 4122) — we validate at parse time so a
// malformed query param falls back to the normal create-session flow.
function readVkSessionIdFromUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const v = new URL(window.location.href).searchParams.get("vk-session");
    if (v && UUID_RE.test(v)) return v.toLowerCase();
  } catch {
    /* malformed URL — fall through */
  }
  return undefined;
}

// `history.replaceState` (NOT `pushState`) — we don't want every newly-
// created session to add a back-button stop. The previous URL was either
// `/` (no-session landing) or another `/sessions/<id>` (after a restore +
// "New session"); in both cases overwriting is the right behavior.
function setSessionUrlPath(id: string): void {
  if (typeof window === "undefined") return;
  const targetPath = `/sessions/${id}`;
  if (window.location.pathname === targetPath) return;
  // Round-1 review fix: preserve `?cwd=...` and the hash across the path
  // rewrite the same way `clearSessionUrlPath` does, otherwise a session
  // created from `/?cwd=/repo` would drop the cwd parameter the next time
  // "New session" remounted the hook (cwd resolution chain breaks).
  const target = `${targetPath}${window.location.search}${window.location.hash}`;
  try {
    window.history.replaceState(null, "", target);
  } catch {
    /* ignore — restoring/updating the URL is best-effort */
  }
}

function clearSessionUrlPath(): void {
  if (typeof window === "undefined") return;
  if (window.location.pathname === "/") return;
  // Preserve the query string + hash so `?cwd=...` survives a stale-id
  // bounce (the cwd resolution chain can still pick it up post-fallback).
  const target = `/${window.location.search}${window.location.hash}`;
  try {
    window.history.replaceState(null, "", target);
  } catch {
    /* ignore */
  }
}

// Resolve the initial cwd from URL → localStorage → env at mount time.
// Splitting URL/localStorage/env into separate try blocks keeps a single
// throwing source (e.g. localStorage disabled) from masking the others.
function readInitialCwd(): string | undefined {
  if (typeof window !== "undefined") {
    try {
      const url = new URL(window.location.href).searchParams.get("cwd");
      if (url && url.trim()) return url.trim();
    } catch {
      /* malformed URL — fall through */
    }
    try {
      const stored = window.localStorage.getItem(CWD_STORAGE_KEY);
      if (stored && stored.trim()) return stored.trim();
    } catch {
      /* storage disabled (private mode / quota) — fall through */
    }
  }
  const env = import.meta.env.VITE_AGENT_SHELL_CWD as string | undefined;
  return env && env.trim() ? env.trim() : undefined;
}

export function useAgentShellRuntime(
  opts: UseAgentShellRuntimeOpts = {},
): UseAgentShellRuntimeResult {
  const propSessionId = opts.sessionId;

  // Lazy init from URL → localStorage → env (see readInitialCwd). Holds the
  // *resolved* cwd; updated by `setCwd` (in-banner input) or cleared on a
  // server 400 so the banner reappears with an actionable error.
  const [resolvedCwd, setResolvedCwd] = useState<string | undefined>(() =>
    readInitialCwd(),
  );
  // `opts.cwd` (caller prop) always wins over the resolved value.
  const cwd = opts.cwd ?? resolvedCwd;

  const setCwd = useCallback((next: string) => {
    const trimmed = next.trim();
    if (!trimmed) return;
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(CWD_STORAGE_KEY, trimmed);
      } catch {
        /* storage disabled — still apply for this tab */
      }
    }
    setResolvedCwd(trimmed);
  }, []);

  // VIB-136 — keep the latest model/effort selection available to
  // `onNew` without re-creating the runtime when they change. A ref +
  // effect (read at call time) is the canonical pattern for "pluck a
  // current value into a stable callback" — the alternative (depending
  // on `opts.model` / `opts.effort` in the `onNew` deps) would reset
  // the assistant-ui runtime on every selector change, which would
  // wipe the message store mid-conversation.
  const overridesRef = useRef<{ model?: string; effort?: string }>({
    model: opts.model,
    effort: opts.effort,
  });
  useEffect(() => {
    overridesRef.current = { model: opts.model, effort: opts.effort };
  }, [opts.model, opts.effort]);

  const [state, dispatch] = useReducer(applyAgUiEvent, initialState);
  // `createdSessionId` is only set when we POST /api/sessions ourselves OR
  // when we successfully restore an existing one via GET /api/sessions/:id
  // (VIB-118). The hook's actual `sessionId` is derived: caller-supplied
  // wins, else the one we created/restored. This avoids a redundant
  // setState-from-prop pattern that the React-hooks lint rule (correctly)
  // flags.
  const [createdSessionId, setCreatedSessionId] = useState<
    string | undefined
  >();
  const sessionId = propSessionId ?? createdSessionId;
  const [sseError, setSseError] = useState<string | undefined>();
  // VIB-131 — the cwd that the active session was actually created or
  // restored with. Set alongside createdSessionId on POST 201 / 409 (the
  // cwd we sent) and on GET-restore success (read from response.cwd).
  // Distinct from `resolvedCwd` so the banner can render the truth in
  // compact mode and surface "saved but not yet applied" via a pending
  // hint when the two diverge.
  const [activeSessionCwd, setActiveSessionCwd] = useState<
    string | undefined
  >();
  // VIB-159 — captured from the GET-restore probe's `source` field.
  // `'vk'` means the bound session is a Vibe Kanban import (read-only:
  // POST /messages 403s). Composer disables Send and the App shows a
  // banner when this is `true`. Native sessions never set it; a fresh
  // POST-created session is implicitly native.
  const [readOnly, setReadOnly] = useState(false);
  // VIB-174 — true when the bound session is a VK session AND the
  // server reported `vk_live_available: true`. In live mode we add
  // `?vk-live=true` to the SSE URL and route the composer's send to
  // the follow-up proxy. Reverts to false on read-only (no live mode).
  const [vkLive, setVkLive] = useState(false);
  // VIB-174 — pending VK approvals indexed by approval_id. Surfaced from
  // Custom SSE events; rendered as approval cards in MessageList.
  const [vkPendingApprovals, setVkPendingApprovals] = useState<
    VkApprovalRequest[]
  >([]);

  // VIB-118 — read the URL once at mount. `opts.initialSessionId` (caller
  // prop) wins for testability. If neither is present, restore is skipped.
  //
  // VIB-174 — the `?vk-session=<uuid>` param wins over the path probe.
  // Binding via that param is the canonical way to attach to a live VK
  // session; the path probe (`/sessions/<uuid>`) is reserved for native
  // session restore on reload.
  const [initialSessionId] = useState<string | undefined>(
    () =>
      opts.initialSessionId ??
      readVkSessionIdFromUrl() ??
      readInitialSessionIdFromUrl(),
  );
  // Two-state machine guarding the create-effect: while the restore probe
  // is in flight we MUST NOT POST /api/sessions (would trip the
  // StrictMode-409 noise from VIB-109 even if the restore succeeds, and
  // would race the GET on a fresh-mount-with-stale-URL). The initializer
  // collapses every "no restore needed" branch (no URL id, or caller
  // provided `propSessionId`) into `'done'` so the restore-effect doesn't
  // need to call `setState` synchronously in its body — that pattern is
  // flagged by `react-hooks/set-state-in-effect`.
  type RestorePhase = "restoring" | "done";
  const [restorePhase, setRestorePhase] = useState<RestorePhase>(() => {
    if (opts.sessionId) return "done";
    const id =
      opts.initialSessionId ??
      readVkSessionIdFromUrl() ??
      readInitialSessionIdFromUrl();
    return id ? "restoring" : "done";
  });

  // `cwd` is only required when we need to create a session ourselves.
  // The App renders an in-banner input when this flips true (VIB-111). We
  // gate on `restorePhase === 'done'` so the banner doesn't flash for the
  // brief window between mount and restore-probe completion.
  const cwdMissing =
    !propSessionId && !createdSessionId && restorePhase === "done" && !cwd;

  // ─── Step 0 (VIB-118): restore on mount when URL carries a session id.
  // GET wins over POST: if the server still has the session we attach
  // without re-creating; on 404 we clear the URL and fall through to the
  // normal cwd-resolution → POST path. Caller-supplied `propSessionId`
  // skips this entirely (the caller already authoritatively knows).
  useEffect(() => {
    if (restorePhase !== "restoring") return;
    // The lazy-init for `restorePhase` already short-circuits these to
    // `'done'`; the guards here are belt-and-braces in case a future
    // change wires `restorePhase` to flip back to `'restoring'`.
    if (propSessionId) return;
    if (!initialSessionId) return;
    let aborted = false;
    void (async () => {
      // Round-1 review fix (BLOCKER → MAJOR): differentiate 404 from
      // transient failures. Conflating them silently replaces the
      // recoverable session with a fresh one during a temporary backend
      // outage — looks like data loss to the user. Only 404 is a stale
      // id; 5xx / 401 / network errors keep the URL + surface an error
      // so the user can reload to retry.
      try {
        const res = await fetch(`/api/sessions/${initialSessionId}`);
        if (aborted) return;
        if (res.ok) {
          // VIB-131 — capture the server-side cwd so the banner's
          // compact mode can show what the restored session actually
          // uses (vs whatever the URL-/storage-/env-resolved cwd
          // happened to be at this mount). The two can diverge if the
          // user changed `?cwd=` between visits or cleared
          // localStorage; the server-recorded value is the truth.
          const body = (await res.json().catch(() => undefined)) as
            | { cwd?: string; source?: string; vk_live_available?: boolean }
            | undefined;
          if (typeof body?.cwd === "string" && body.cwd) {
            setActiveSessionCwd(body.cwd);
          }
          // VIB-159 — surface `source: 'vk'` so the composer + banner
          // can render read-only affordances. Native rows omit `source`
          // (or set it to 'native') — either case leaves readOnly false.
          //
          // VIB-174 — when the server reports `vk_live_available`, flip
          // into live co-drive mode: the composer stays enabled, the
          // SSE URL gets `?vk-live=true`, and onNew routes to the
          // follow-up proxy. The VK row still has `source: 'vk'` but
          // we don't mark it read-only.
          if (body?.source === "vk") {
            if (body.vk_live_available === true) {
              setVkLive(true);
            } else {
              setReadOnly(true);
            }
          }
          setCreatedSessionId(initialSessionId);
          setSseError(undefined);
          setRestorePhase("done");
          return;
        }
        if (res.status === 404) {
          // Session is gone — clear the URL so the create-effect runs
          // on `/` (and a reload doesn't re-probe a known-bad id),
          // then fall through.
          clearSessionUrlPath();
          setRestorePhase("done");
          return;
        }
        // Transient/non-404 (5xx, 401, etc.) — KEEP the URL so the
        // user's reload retries the same id; surface the error via
        // `sseError` so the composer banner is informative. We
        // intentionally do NOT advance to `'done'`: that would let the
        // create-effect run and overwrite the (recoverable) session
        // the user was trying to restore.
        setSseError(
          `session_restore_failed: HTTP ${res.status} (reload to retry)`,
        );
      } catch (err) {
        if (aborted) return;
        // Same rationale as the non-404 branch — keep URL, surface
        // error, stay in `'restoring'` so a reload retries.
        const msg = err instanceof Error ? err.message : String(err);
        setSseError(`session_restore_failed: ${msg} (reload to retry)`);
      }
    })();
    return () => {
      aborted = true;
    };
  }, [restorePhase, initialSessionId, propSessionId]);

  // ─── Step 1: ensure a session exists on mount. ──────────────────────
  useEffect(() => {
    if (restorePhase !== "done") return;
    if (propSessionId) return;
    if (createdSessionId) return;
    if (!cwd) return;
    let aborted = false;
    void (async () => {
      try {
        // VIB-197 — forward the executor choice when the caller has
        // one set. Server falls back to env.executor when this field
        // is absent (preserves the legacy `AGENT_SHELL_EXECUTOR=...`
        // workflow). Omit the field entirely (don't send `null`) so
        // the route's "missing vs explicit-undefined" branch picks the
        // env-fallback path.
        const sessionBody: Record<string, unknown> = { cwd };
        if (opts.executor !== undefined) {
          sessionBody.executor = opts.executor;
        }
        const res = await fetch("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sessionBody),
        });
        if (aborted) return;
        if (res.ok) {
          const body = (await res.json()) as { session_id: string };
          setCreatedSessionId(body.session_id);
          // VIB-131 — the cwd we POSTed is what the server bound. Stash
          // it as the active-session cwd so subsequent saves (which
          // mutate `resolvedCwd`) don't clobber the compact banner's
          // display of the truly-active value.
          setActiveSessionCwd(cwd);
          setSseError(undefined);
          // VIB-118: encode the new session id in the URL so reload
          // restores it instead of creating a fresh one. `replaceState`
          // (NOT push) keeps the back button sane.
          setSessionUrlPath(body.session_id);
          return;
        }
        if (res.status === 409) {
          // Session already running — adopt it (single-session-per-process
          // by design in v0.1; the existing one is ours).
          const body = (await res.json()) as { session_id?: string };
          if (body.session_id) {
            // VIB-131 R2 review fix: a 409 has two realistic sources —
            // (a) StrictMode double-mount in the same tab (sent `cwd`
            // matches the existing session) and (b) another tab/process
            // having created the session first, possibly with a
            // *different* cwd. The 409 body doesn't carry `cwd`, but
            // the GET route does — fetch it before locking in the
            // active-session cwd. Falling back to local `cwd` only on
            // GET failure preserves correctness for case (a) when the
            // backend hiccups; case (b) gets the truth.
            //
            // CRITICAL ORDERING — do the GET *before* `setCreatedSessionId`.
            // `setCreatedSessionId` mutates a dep of this very effect, so
            // React schedules a cleanup-then-rerun; the cleanup flips
            // `aborted = true` and any post-GET setStates short-circuit.
            // Resolving `resolvedActiveCwd` first, then dispatching both
            // setStates in the same synchronous tick, keeps them batched
            // and the active cwd lands deterministically. Hard-won
            // earlier in this hook (see VIB-118 restore-phase init).
            let resolvedActiveCwd: string = cwd;
            try {
              const gres = await fetch(`/api/sessions/${body.session_id}`);
              if (aborted) return;
              if (gres.ok) {
                const gbody = (await gres.json().catch(() => undefined)) as
                  | { cwd?: string }
                  | undefined;
                if (typeof gbody?.cwd === "string" && gbody.cwd) {
                  resolvedActiveCwd = gbody.cwd;
                }
              }
            } catch {
              if (aborted) return;
              /* fall through with the local-cwd fallback already set */
            }
            if (aborted) return;
            setCreatedSessionId(body.session_id);
            setActiveSessionCwd(resolvedActiveCwd);
            // Reflect the adopted id in the URL — same rationale as the
            // 201 path. Strict-mode-409 paths land here on the second
            // run; the first run already set it, but re-asserting is a
            // no-op when paths match.
            setSessionUrlPath(body.session_id);
            return;
          }
        }
        const body = (await res.json().catch(() => undefined)) as
          | { error?: string }
          | undefined;
        const msg = body?.error ?? `HTTP ${res.status}`;
        setSseError(`session_create_failed: ${msg}`);
        if (res.status === 400) {
          // Validation failure (e.g. cwd_not_found) — clear the bad value
          // from state + storage so the banner reappears for re-entry,
          // and reloads don't immediately retry the same broken path.
          if (typeof window !== "undefined") {
            try {
              window.localStorage.removeItem(CWD_STORAGE_KEY);
            } catch {
              /* ignore */
            }
          }
          setResolvedCwd(undefined);
        }
      } catch (err) {
        if (!aborted) {
          setSseError(
            `session_create_failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    })();
    return () => {
      aborted = true;
    };
    // VIB-197 — `opts.executor` is intentionally excluded from the dep
    // array: it's a session-create-time choice, not a mid-session knob.
    // Adding it would tear down + re-create the session on every UI
    // toggle of the executor selector, which is the wrong UX (the
    // user expects the selector to apply on the NEXT "New session",
    // per the banner's hint text). The eslint rule is suppressed
    // rather than satisfied to make the intent explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restorePhase, propSessionId, createdSessionId, cwd]);

  // ─── Step 2: SSE channel + reducer dispatch with reconnect/backoff. ──
  useEffect(() => {
    if (!sessionId) return;
    // Wait until the restore probe completes so the SSE connect has the
    // accurate `vkLive` flag (the probe sets it before flipping
    // restorePhase = 'done'). Without this guard the first connect
    // would open without `?vk-live=true` and the server would close
    // the channel after the warm-reconnect minimal terminal pair.
    if (restorePhase !== "done") return;

    let cancelled = false;
    let attempt = 0;
    let backoffTimer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | undefined;
    // VIB-129 R2 — `replayCompleted` flips ONLY when the server sends
    // its `Custom { name: 'replay_complete' }` sentinel at the end of
    // the historical burst. Until then, every (re)connect requests
    // `?replay=true` so a stream that dies mid-replay can recover the
    // full transcript on the next attempt. Once the sentinel arrives
    // we know the client has the complete history and subsequent
    // reconnects can use the warm path (no replay) which avoids
    // double-feeding non-idempotent reducer events
    // (`TextMessageContent`, `ToolCallStart`/`Args`/`Result`).
    let replayCompleted = false;

    const cleanup = () => {
      if (backoffTimer !== undefined) clearTimeout(backoffTimer);
      backoffTimer = undefined;
      source?.close();
      source = undefined;
    };

    const connect = (): void => {
      if (cancelled) return;
      const path = `/api/sessions/${sessionId}/events`;
      const wantsReplay = !replayCompleted;
      // Reset reducer state on every `?replay=true` connect — not just
      // at effect start. A mid-replay drop must retry with a fresh
      // slate; without the per-connect reset the partial-then-retry
      // sequence would re-feed historical events on top of the
      // partial state and duplicate non-idempotent content.
      if (wantsReplay) {
        dispatch({ type: "__resetForReplay" });
      }
      // VIB-174 — `?vk-live=true` on every connect when bound to a
      // VK live session. The server's events route gates this on the
      // feature flag + vkApiBase, so a stray flag on a non-live build
      // is a no-op. Replay still happens on the first connect so the
      // user sees historical entries before the live deltas attach.
      const params: string[] = [];
      if (wantsReplay) params.push("replay=true");
      if (vkLive) params.push("vk-live=true");
      const url = params.length > 0 ? `${path}?${params.join("&")}` : path;
      const es = new EventSource(url);
      source = es;
      // EVENT_TYPES is a const-tuple of the 11 AG-UI event types. We
      // attach a typed listener for each so the SSE `event:` line drives
      // the right discriminant. Bare `onmessage` would only see events
      // with no `event:` field (i.e., none of ours).
      for (const t of EVENT_TYPES) {
        es.addEventListener(t, (raw: MessageEvent) => {
          try {
            const parsed = JSON.parse(raw.data as string) as AgUiEvent;
            // VIB-129 R2 — intercept the replay-complete sentinel.
            // It's an internal protocol marker (NOT an AG-UI event the
            // reducer cares about); flipping `replayCompleted` here
            // gates subsequent reconnects out of the replay path.
            if (parsed.type === "Custom" && parsed.name === "replay_complete") {
              replayCompleted = true;
              return;
            }
            // VIB-174 — intercept VK live approvals state. The reducer
            // doesn't model approvals (they're a transient UI affordance,
            // not part of the message timeline), so we keep that state
            // in the hook and pass it to the UI alongside the runtime.
            if (parsed.type === "Custom") {
              if (parsed.name === "vk_live_approvals_snapshot") {
                const v = parsed.value as {
                  approvals?: VkApprovalRequest[];
                } | null;
                setVkPendingApprovals(v?.approvals ?? []);
                return;
              }
              if (parsed.name === "vk_live_approval_pending") {
                const v = parsed.value as {
                  approval?: VkApprovalRequest;
                } | null;
                if (v?.approval) {
                  setVkPendingApprovals((prev) => {
                    const next = prev.filter((a) => a.id !== v.approval!.id);
                    next.push(v.approval!);
                    return next;
                  });
                }
                return;
              }
              if (
                parsed.name === "vk_live_approval_cleared" ||
                parsed.name === "vk_live_approval_resolved"
              ) {
                const v = parsed.value as { approvalId?: string } | null;
                if (v?.approvalId) {
                  setVkPendingApprovals((prev) =>
                    prev.filter((a) => a.id !== v.approvalId),
                  );
                }
                return;
              }
            }
            dispatch(parsed);
          } catch (err) {
            // Malformed payload — log + flip sseError so the banner can
            // surface it; the reducer doesn't see corrupt events.
            console.error("[agent-shell] failed to parse SSE event", t, err);
          }
        });
      }
      es.onopen = () => {
        attempt = 0;
        setSseError(undefined);
      };
      es.onerror = () => {
        // VIB-129 — on ANY error, tear down + reschedule via our
        // backoff. We deliberately do NOT let the browser auto-
        // reconnect with the original URL: that URL has `?replay=true`
        // set on the initial connect, and an auto-reconnect with the
        // cached URL would re-feed the reducer with full history,
        // duplicating `TextMessageContent`/`ToolCallStart` (NOT
        // idempotent). Closing the EventSource forces readyState to
        // CLOSED so the browser stops trying; our backoff then opens
        // a fresh `EventSource` pointing at the no-replay URL.
        if (es.readyState !== EventSource.CLOSED) {
          try {
            es.close();
          } catch {
            /* already closed */
          }
        }
        source = undefined;
        attempt += 1;
        const delayMs = Math.min(30_000, 1000 * 2 ** (attempt - 1));
        setSseError(
          `sse_disconnected: reconnecting in ${Math.round(delayMs / 1000)}s (attempt ${attempt})`,
        );
        backoffTimer = setTimeout(connect, delayMs);
      };
    };

    connect();
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [sessionId, vkLive, restorePhase]);

  // ─── Step 3: auto-clear `state.lastError` after 5s. ──────────────────
  // T4 spec: RunError sets lastError; the banner clears after 5s. Uses
  // the reducer's internal `__clearLastError` action.
  useEffect(() => {
    if (!state.lastError) return;
    const t = setTimeout(() => {
      dispatch({ type: "__clearLastError" });
    }, 5000);
    return () => clearTimeout(t);
  }, [state.lastError]);

  // ─── Step 4: assistant-ui adapter callbacks. ─────────────────────────
  const onNew = useCallback(
    async (append: {
      content: ReadonlyArray<{ type: string; text?: string }>;
    }) => {
      if (!sessionId) throw new Error("no_session");
      // The append.content can be a string-shaped or part-array shape.
      // assistant-ui passes parts; concatenate text parts. Non-text parts
      // are ignored in v0.1 (no attachments yet).
      const text = (append.content ?? [])
        .filter((p) => p.type === "text" && typeof p.text === "string")
        .map((p) => p.text ?? "")
        .join("");
      if (!text) return;
      // VIB-136 — surface the current selector values with each turn.
      // Round-1 review fix: omit `model` / `effort` entirely when the
      // ref's value is `undefined` (== user has NOT explicitly chosen
      // an override). This preserves the pre-VIB-136 path where a
      // body without these fields lets the server fall back to its
      // env / CLI defaults — sending `undefined` would JSON-serialise
      // to a missing field, but conditional spread keeps the wire
      // shape obvious to anyone reading the network panel.
      const { model, effort } = overridesRef.current;
      const payload: Record<string, string> = { text };
      if (model !== undefined) payload.model = model;
      if (effort !== undefined) payload.effort = effort;
      // VIB-174 — in VK live mode the composer's send routes to the
      // follow-up proxy. The proxy POSTs to VK's
      // `/api/sessions/:id/follow-up`; VK spawns a new execution
      // process and the agent-shell live consumer picks it up via
      // the lifecycle WS automatically.
      const targetUrl = vkLive
        ? `/api/vk-sessions/${sessionId}/follow-up`
        : `/api/sessions/${sessionId}/messages`;
      const res = await fetch(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        // 409 = session_busy (another turn in flight); 404 = session gone.
        // Surface via sseError; user can retry from the composer.
        const body = (await res.json().catch(() => undefined)) as
          | { error?: string }
          | undefined;
        setSseError(
          `message_post_failed: ${body?.error ?? `HTTP ${res.status}`}`,
        );
      }
    },
    [sessionId, vkLive],
  );

  const onCancel = useCallback(async () => {
    if (!sessionId) return;
    try {
      await fetch(`/api/sessions/${sessionId}/cancel`, { method: "POST" });
    } catch (err) {
      setSseError(
        `cancel_failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }, [sessionId]);

  // VIB-151 — POST to the soft-interrupt buffer. The server is the source
  // of truth: the banner row only appears once the matching
  // `MidTurnPending` SSE event lands. Non-2xx responses surface via
  // sseError so the composer can render an error hint without changing
  // its enabled-state contract.
  const submitPending = useCallback(
    async (text: string) => {
      if (!sessionId) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      try {
        const res = await fetch(`/api/sessions/${sessionId}/pending`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: trimmed }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => undefined)) as
            | { error?: string }
            | undefined;
          setSseError(
            `pending_post_failed: ${body?.error ?? `HTTP ${res.status}`}`,
          );
        }
      } catch (err) {
        setSseError(
          `pending_post_failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [sessionId],
  );

  // VIB-151 — DELETE the pending entry from the server's queue.
  // Idempotent on the server side; a `{removed: false}` response is
  // treated as success (the entry was already drained or canceled).
  const cancelPending = useCallback(
    async (pendingId: string) => {
      if (!sessionId) return;
      try {
        const res = await fetch(
          `/api/sessions/${sessionId}/pending/${pendingId}`,
          { method: "DELETE" },
        );
        if (!res.ok && res.status !== 404) {
          const body = (await res.json().catch(() => undefined)) as
            | { error?: string }
            | undefined;
          setSseError(
            `pending_delete_failed: ${body?.error ?? `HTTP ${res.status}`}`,
          );
        }
      } catch (err) {
        setSseError(
          `pending_delete_failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [sessionId],
  );

  // VIB-174 — respond to a pending VK approval via the proxy route.
  // The proxy forwards to VK's `POST /api/approvals/{id}/respond` with
  // the canonical `ApprovalResponse { execution_process_id, status }`
  // shape. Errors surface via sseError; the approval card disappears
  // when `vk_live_approval_cleared` lands on SSE (server-authoritative).
  const respondToApproval = useCallback(
    async (
      approvalId: string,
      outcome: VkApprovalOutcome,
      executionProcessId: string,
    ) => {
      try {
        const res = await fetch(`/api/vk-approvals/${approvalId}/respond`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            execution_process_id: executionProcessId,
            status: outcome,
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => undefined)) as
            | { error?: string }
            | undefined;
          setSseError(
            `approval_respond_failed: ${body?.error ?? `HTTP ${res.status}`}`,
          );
        }
      } catch (err) {
        setSseError(
          `approval_respond_failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [],
  );

  // ─── Step 5: convert internal ThreadMessage → assistant-ui's
  //          ThreadMessageLike (TD §6.4). The internal `parts` array is
  //          already in source order; map each part 1:1 to its
  //          ThreadMessageLike content-part shape (built-in `text` for
  //          text parts, custom `data-thinking` / `data-tool-call` for
  //          the rest — T5 registers MessagePartComponents for those
  //          two custom types).
  const convertMessage = useCallback((tm: ThreadMessage): ThreadMessageLike => {
    if (tm.role === "user") {
      return {
        id: tm.id,
        role: "user",
        content: [{ type: "text", text: tm.text }],
      };
    }
    // VIB-138 — group consecutive tool-call parts into "tool sequences"
    // for the outer fold. Singletons stay as `data-tool-call` so the
    // existing inner-card renderer applies without an outer wrapper.
    // Multi-tool runs emit one `data-tool-sequence` carrying the full
    // ordered list, which `<ToolSequenceFold>` collapses to a single
    // summary line by default.
    const grouped = groupAssistantParts(tm.parts);
    const content = grouped.map((g) => {
      if (g.kind === "text") {
        return { type: "text" as const, text: g.text };
      }
      if (g.kind === "thinking") {
        return {
          type: "data-thinking" as const,
          data: { thinking: g.thinking },
        };
      }
      if (g.kind === "tool-call") {
        return {
          type: "data-tool-call" as const,
          data: {
            toolCallId: g.call.toolCallId,
            toolCallName: g.call.toolCallName,
            argsJson: g.call.argsJson,
            result: g.call.result,
          },
        };
      }
      return {
        type: "data-tool-sequence" as const,
        data: { calls: g.calls },
      };
    });
    // Rule B — empty `TextMessage` envelopes are valid. An assistant
    // message with zero parts is still rendered (the bubble exists but
    // has no body); assistant-ui requires at least one content part,
    // so seed an empty text part for the no-parts case.
    const safeContent =
      content.length > 0 ? content : [{ type: "text" as const, text: "" }];
    return {
      id: tm.id,
      role: "assistant",
      content: safeContent,
      // Per-message `status` is mapped 1:1 from the reducer state.
      // Review fix #2: `RunFinished{cancelled}` produces
      // `incomplete/cancelled` (not `complete`), `RunError` produces
      // `incomplete/error` (not `running`).
      status: tm.status,
    };
  }, []);

  // ─── Step 6: assemble the assistant-ui runtime. ──────────────────────
  // Memoise the messages array reference per state.messages — assistant-ui
  // diffs on identity, so a fresh array each render would defeat its
  // bookkeeping.
  //
  // VIB-184 — apply cross-message tool-burst merging before handing the
  // list to assistant-ui. In real Claude agentic flows each tool_result
  // bumps `message.id`, so consecutive tool calls land in separate
  // ThreadMessages. The VIB-138 grouping (`groupAssistantParts`) only
  // folds within one message; the merger pulls trailing tool-only
  // assistant messages back into the prior one so the burst then folds
  // visually as a single sequence. The first message's id is preserved
  // so assistant-ui's identity-diff still sees a stable bubble.
  const messages = useMemo(
    () => mergeAssistantToolBursts(state.messages),
    [state.messages],
  );

  const runtime = useExternalStoreRuntime<ThreadMessage>({
    messages,
    isRunning: state.isRunning,
    onNew,
    onCancel,
    convertMessage,
  });

  // The cwd-missing case is now communicated via `cwdMissing` + the
  // in-banner input rendered by the App, not via `sseError` (VIB-111).
  // VIB-131 — `cwd` (saved/resolved) and `activeSessionCwd` (the running
  // session's actual cwd) are both exposed so the banner can render the
  // truth in compact mode AND surface "saved but pending" honestly.
  return {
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
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Constants.

const EVENT_TYPES: readonly AgUiEventType[] = [
  "RunStarted",
  "RunFinished",
  "RunError",
  "TextMessageStart",
  "TextMessageContent",
  "TextMessageEnd",
  "ToolCallStart",
  "ToolCallArgs",
  "ToolCallEnd",
  "ToolCallResult",
  "Custom",
  // VIB-151 — soft mid-turn interrupt lifecycle. Server emits via the same
  // SSE channel; the reducer dispatches by `type` like every other event.
  // Listed explicitly so a typed `addEventListener(<type>)` is registered
  // for each (a bare `onmessage` would skip events that carry an `event:`
  // line, which is every AG-UI event in this stream).
  "MidTurnPending",
  "MidTurnCanceled",
  "MidTurnDelivered",
] as const;
