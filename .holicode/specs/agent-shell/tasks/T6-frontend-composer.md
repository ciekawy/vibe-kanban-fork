# T6 — Frontend: composer wiring (send + cancel)

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §6 |
| Story | STORY-02 (Scenarios 1, 4) |
| Type | functional |
| Size | XS (≤ 1 day) |
| Status | active |
| Components | `experiments/agent-shell/web/components/Composer.tsx`, `App.tsx` |

## Description

Add the composer: a textarea + Send button + (when running) a Stop button.
Wires user input through `runtime.thread.append()` (which T4's `onNew`
already POSTs to the backend). Stop calls the runtime's `onCancel` (which
T4 already wired to `POST /api/sessions/:id/cancel`).

## Files to Create

```
experiments/agent-shell/web/components/
└── Composer.tsx
```

## Files to Modify

- `experiments/agent-shell/web/App.tsx` — replace the placeholder composer
  strip from T5 with `<Composer/>`.

## Implementation Steps

1. `Composer.tsx`:
   - A controlled `<textarea>` (no rich editor; plain text in v0.1).
   - Submit on `Cmd/Ctrl+Enter` or Send button click.
   - Calls `runtime.thread.append({ role: "user", content: [{ type:
     "text", text }] })` (the runtime is the one from T4's hook).
   - Disables Send while `isRunning` is true; shows Stop instead.
   - Stop calls `runtime.thread.cancelRun()` (or the equivalent
     assistant-ui ThreadRuntime cancel API; verify with
     `WebFetch
     https://www.assistant-ui.com/docs/api-reference/runtimes/ThreadRuntime`).
2. Display a small status line above the composer: "Ready" / "Running…" /
   "Error: <msg>" driven by `runtime.thread.state` (or the hook's
   exposed `error`).
3. Add a tiny "New session" affordance — a button that:
   - Calls `POST /api/sessions/:id/cancel` on the current session.
   - Hits `POST /api/sessions { cwd }` to acquire a new one (CWD is the
     same env-var-driven default as T4).
   - Re-mounts the runtime hook (lift `key={sessionId}` on the runtime
     provider parent).
   This gives the user a way out of a `failed` session without touching
   curl.

## Acceptance Criteria

- [ ] `bun run check` passes.
- [ ] `bun run lint` passes.
- [ ] Typing in the composer + Send produces a user message in the
      transcript and an assistant response (if `claude` is reachable or
      the mock fixture is active).
- [ ] During an in-flight turn, the Send button is replaced by Stop;
      clicking Stop kills the turn within 3s (verified visually +
      via JSONL log having a `run_cancelled` Custom event).
- [ ] After Stop, the composer is enabled again.
- [ ] After an error (force one by killing claude or pointing
      `CLAUDE_BIN` at `/bin/false`), the status banner shows "Error:
      …", and clicking "New session" recovers.
- [ ] Composer + status banner together ≤ 80 SLOC.

## Validation Commands

```bash
cd experiments/agent-shell
bun run check
bun run lint
bun run dev &
# Manual: type "say hi" + Send; verify response. Type a long message,
# Send, then click Stop within 1s; verify cancel works.
```

## Notes

- Composer is intentionally minimalist; no slash commands, no
  attachments, no multi-line affordances beyond `<textarea>`'s natural
  wrapping. KISS.
- If `runtime.thread.cancelRun()` isn't a thing on the current
  assistant-ui version, use the hook-exposed `cancel` callback that
  T4 wired directly. Either path is acceptable — pick the smaller one.

## Out of Scope (TD-FOLLOWUPs)

- Slash commands, attachment upload, paste-image (TD-FOLLOWUPs).
- Edit-and-rerun affordance (TD-FOLLOWUP-2).
- Model selector (TD-FOLLOWUP-5).
