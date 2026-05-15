// Composer — composer-primitive-backed input + Send/Stop button, status
// line, and a "New session" escape hatch. Pre-VIB-149 this used a raw
// controlled textarea; VIB-149 migrated to `ComposerPrimitive.Input`
// inside `ComposerPrimitive.Root` so the slash-command adapter
// (`unstable_useSlashCommandAdapter` per A1 §A.5) can register a trigger
// against the composer plugin context. The Send button design and the
// composer-related test ids are preserved.
//
// VIB-117: while a turn is in flight (`isRunning`), Stop renders alongside
// Send as the user's escape hatch.
//
// VIB-122: Send is rendered as an icon button (↑ arrow) overlaid inside
// the textarea container at bottom-inline-end (bottom-right LTR / bottom-
// left RTL). The textarea wrap is `position: relative` and the textarea
// gets `padding-inline-end` so user text never runs under the icon. The
// `aria-label` ("Send message" / "Queue message for next boundary")
// preserves the `getByRole('button', { name: 'Send' })` accessible-name
// match used by existing e2e specs; the `data-testid="composer-send"`
// selector is also preserved.
//
// VIB-149 slash commands: a `ComposerPrimitive.Unstable_TriggerPopover` is
// rendered alongside the input with `char="/"`. The popover is hosted at
// the App level via `Unstable_TriggerPopoverRoot`. The adapter + command
// registry live below (`SlashCommandTrigger`).
//
// VIB-151: composer STAYS ENABLED during a turn (Send is NOT disabled when
// `isRunning`). Submitting while `isRunning` routes via `onSendPending(text)`
// into the server-side soft-interrupt buffer; the resulting `MidTurnPending`
// event lands a banner row above the composer (rendered by App.tsx). At the
// next successful turn boundary the server drains the buffer and opens a
// new turn whose prompt is prefixed `[USER MID-TURN] <ISO8601> <text>` per
// C3 §3 Model B. Idle submits remain routed through `composerRuntime.send()`
// (= POST /messages via the `useExternalStoreRuntime.onNew` handler).
//
// Keyboard Ctrl/⌘+Enter: ComposerPrimitive.Input's `submitMode="ctrlEnter"`
// would call `composerRuntime.send()` directly when isRunning, which would
// POST `/messages` and get back 409. We intercept Ctrl+Enter via `onKeyDown`
// while isRunning and route to `onSendPending` instead.

import {
  useCallback,
  useMemo,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import {
  ComposerPrimitive,
  unstable_useSlashCommandAdapter,
  useAssistantRuntime,
  useComposer,
  useComposerRuntime,
  type Unstable_SlashCommand,
} from '@assistant-ui/react';

interface ComposerProps {
  isRunning: boolean;
  sessionReady: boolean;
  cwdMissing: boolean;
  error: string | undefined;
  onNewSession: () => void;
  // VIB-151 — invoked by Send (or ⌘/Ctrl+Enter) when `isRunning` is true.
  // POSTs to `/api/sessions/:id/pending`; the banner appears once the
  // matching `MidTurnPending` SSE event lands. The composer clears the
  // textarea on dispatch (same as the idle Send path).
  onSendPending: (text: string) => void | Promise<void>;
  // VIB-149 — exposed to the slash adapter so `/dump` can serialize the
  // current state. Optional; when omitted `/dump` shows a stub message.
  onDumpSession?: () => void;
  // VIB-159 — true when the bound session is a VK import (read-only).
  // POST /messages 403s server-side; this prop is the UX affordance —
  // disables Send, swaps the status line, and keeps a "New session"
  // escape hatch usable so the user can navigate out of the read-only
  // view back to a fresh native session.
  readOnly?: boolean;
}

export function Composer({
  isRunning,
  sessionReady,
  cwdMissing,
  error,
  onNewSession,
  onSendPending,
  onDumpSession,
  readOnly = false,
}: ComposerProps) {
  const status = readOnly
    ? 'Read-only — VK session replay (use New session to write)'
    : error
      ? `Error: ${error}`
      : isRunning
        ? 'Running… (typing now queues for next boundary)'
        : sessionReady
          ? 'Ready'
          : cwdMissing
            ? 'Set a working directory above to start a session.'
            : 'Connecting…';

  return (
    <div className="composer" data-readonly={readOnly ? 'true' : undefined}>
      <div className="composer-status">
        <span className={error || cwdMissing ? 'err' : ''}>{status}</span>
        <button type="button" className="composer-new" onClick={onNewSession}>
          New session
        </button>
      </div>
      <ComposerPrimitive.Root
        className="composer-form"
        data-testid="composer-form"
      >
        <SlashCommandTrigger
          onClearConversation={onNewSession}
          onDumpSession={onDumpSession}
        />
        <ComposerInputArea
          isRunning={isRunning}
          sessionReady={sessionReady}
          cwdMissing={cwdMissing}
          onSendPending={onSendPending}
          readOnly={readOnly}
        />
      </ComposerPrimitive.Root>
    </div>
  );
}

function ComposerInputArea({
  isRunning,
  sessionReady,
  cwdMissing,
  onSendPending,
  readOnly,
}: {
  isRunning: boolean;
  sessionReady: boolean;
  cwdMissing: boolean;
  onSendPending: (text: string) => void | Promise<void>;
  readOnly: boolean;
}) {
  const runtime = useAssistantRuntime();
  const composerRuntime = useComposerRuntime({ optional: true });
  // `text.trim() === ''` mirrors the pre-VIB-149 `!text.trim()` Send guard.
  // We read directly from composer state so the button updates on each
  // keystroke without an extra controlled-state mirror.
  const composerText = useComposer((s) => s.text);
  const hasText = composerText.trim().length > 0;

  const stop = useCallback(() => {
    runtime.thread.cancelRun();
  }, [runtime]);

  // VIB-151 — Send stays enabled while a turn is in flight: submitting
  // queues the message for the next boundary instead of dispatching now.
  // The only disable axes are "no session yet" and "empty text".
  // VIB-159 — `readOnly` (VK-imported sessions) adds a third axis;
  // POST /messages would 403 server-side, so we fail closed in the UI.
  const sendDisabled = readOnly || !sessionReady || !hasText;

  // VIB-111: when cwd is missing the disabled Send button gets a tooltip
  // pointing at the banner above it, so a hover reveals why nothing happens.
  // VIB-151: while a run is in flight, Send is *enabled* and submitting
  // queues the message for the next turn boundary. The tooltip reflects
  // that intent so the user knows the click won't be ignored.
  // VIB-159: read-only takes precedence so the user sees the explanation
  // even on an empty composer (where `!hasText` would otherwise win).
  const sendTitle = readOnly
    ? 'Read-only VK session — click "New session" to start a writable one.'
    : cwdMissing
      ? 'Set a working directory in the banner above to enable sending.'
      : !hasText
        ? 'Type a message first.'
        : !sessionReady
          ? 'Waiting for a session to be created…'
          : isRunning
            ? 'Agent is running — your message will deliver at the next turn boundary.'
            : undefined;

  const handleSend = useCallback(() => {
    if (sendDisabled || !composerRuntime) return;
    if (isRunning) {
      // VIB-151 — soft mid-turn interrupt; queue for next turn boundary.
      const trimmed = composerText.trim();
      if (!trimmed) return;
      void onSendPending(trimmed);
      composerRuntime.setText('');
    } else {
      composerRuntime.send();
    }
  }, [sendDisabled, composerRuntime, isRunning, composerText, onSendPending]);

  // VIB-151 — intercept Ctrl/⌘+Enter while a turn is running. Without this
  // ComposerPrimitive.Input's `submitMode="ctrlEnter"` would call
  // `composerRuntime.send()` which routes through `onNew` and POSTs to
  // `/messages` — getting back a 409 from the server.
  // VIB-159 R1 (review-loop fix) — same trap exists in `readOnly` mode:
  // when `readOnly && !isRunning` the primitive's built-in submit path
  // would still fire on Ctrl/⌘+Enter and POST /messages → 403 from the
  // server (then surface as a stale `sseError` toast). Hard-block the
  // keyboard submit in either gate (`readOnly` OR `isRunning`); the
  // `handleSend` branch below is reached only for `isRunning` because
  // `sendDisabled` already includes `readOnly` and short-circuits.
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (!isRunning && !readOnly) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (readOnly) return; // never submit on a read-only session
        handleSend();
      }
    },
    [isRunning, readOnly, handleSend],
  );

  return (
    <div className="composer-row">
      <div className="composer-input-wrap">
        <ComposerPrimitive.Input
          className="composer-input"
          data-testid="composer-input"
          placeholder="Type a message — ⌘/Ctrl+Enter to send"
          submitMode="ctrlEnter"
          rows={3}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="composer-send-icon"
          onClick={handleSend}
          disabled={sendDisabled}
          title={sendTitle}
          aria-label={
            isRunning ? 'Queue message for next boundary' : 'Send message'
          }
          data-testid="composer-send"
          data-mode={isRunning ? 'pending' : 'send'}
        >
          <span className="composer-send-arrow" aria-hidden="true">
            ↑
          </span>
        </button>
      </div>
      {isRunning && (
        <button type="button" className="composer-btn stop" onClick={stop}>
          Stop
        </button>
      )}
    </div>
  );
}

// VIB-149 — slash command surface. Commands are intentionally small in
// v0.1 (per A1 §A.5: "start small, justify each command"):
//
//   /clear  — start a fresh session (confirm prompt to guard against an
//             accidental `Enter` selecting it). Same code path as the
//             header's "New session" button.
//   /dump   — emit the current session id + cwd into the composer text
//             via the parent-provided callback. Diagnostic only — the
//             parent owns the actual serialization.
//
// `/redo` is intentionally deferred: agent-shell v0.1 has no concept of
// "re-run last user message" yet — the runtime is single-turn-in-flight
// and there's no edit-and-resend wiring. We'll add it once the v0.2
// composer mode-machine lands (A1 §A.8).
//
// The popover renders via the `Unstable_TriggerPopover{Root, Action,
// Items, Item}` surface. `Root` is hosted at the App level so the
// composer can also expose other triggers (e.g. `@` mentions) without
// each one re-wrapping the input.
function SlashCommandTrigger({
  onClearConversation,
  onDumpSession,
}: {
  onClearConversation: () => void;
  onDumpSession?: () => void;
}): ReactElement | null {
  const commands = useMemo<readonly Unstable_SlashCommand[]>(
    () => [
      {
        id: 'clear',
        label: '/clear',
        description: 'Start a new session (current conversation will be released).',
        execute: () => {
          // Defensive confirm guard so an accidental Enter on the highlighted
          // item doesn't wipe a long conversation by surprise. Browser
          // `confirm` keeps the popover code dependency-free.
          if (typeof window === 'undefined') {
            onClearConversation();
            return;
          }
          const ok = window.confirm(
            'Clear conversation and start a fresh session?',
          );
          if (ok) onClearConversation();
        },
      },
      {
        id: 'dump',
        label: '/dump',
        description: 'Print a JSON snapshot of the current session (diagnostic).',
        execute: () => {
          onDumpSession?.();
        },
      },
    ],
    [onClearConversation, onDumpSession],
  );

  const slash = unstable_useSlashCommandAdapter({
    commands,
    removeOnExecute: true,
  });

  return (
    <ComposerPrimitive.Unstable_TriggerPopover
      char="/"
      adapter={slash.adapter}
      className="slash-popover"
      data-testid="slash-popover"
    >
      <ComposerPrimitive.Unstable_TriggerPopover.Action
        onExecute={slash.action.onExecute}
        removeOnExecute={slash.action.removeOnExecute}
      />
      <div
        className="slash-popover-body"
        data-testid="slash-popover-body"
      >
        <ComposerPrimitive.Unstable_TriggerPopoverItems>
          {(items) => (
            <ul className="slash-popover-list">
              {items.map((item, idx) => (
                <ComposerPrimitive.Unstable_TriggerPopoverItem
                  key={item.id}
                  item={item}
                  index={idx}
                  className="slash-popover-item"
                  data-testid={`slash-popover-item-${item.id}`}
                  render={<li />}
                >
                  <span className="slash-popover-item-label">
                    {item.label || item.id}
                  </span>
                  {item.description && (
                    <span className="slash-popover-item-description">
                      {item.description}
                    </span>
                  )}
                </ComposerPrimitive.Unstable_TriggerPopoverItem>
              ))}
            </ul>
          )}
        </ComposerPrimitive.Unstable_TriggerPopoverItems>
      </div>
    </ComposerPrimitive.Unstable_TriggerPopover>
  );
}
