# T4 — Frontend: useAgentShellRuntime (assistant-ui ExternalStoreRuntime)

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §6 |
| Story | STORY-02 (frontend-side acceptance) |
| Type | functional |
| Size | S (2 days) |
| Status | active |
| Components | `experiments/agent-shell/web/runtime/{useAgentShellRuntime.ts,reducer.ts,types.ts}` |

## Description

Build the frontend hook that consumes the AG-UI SSE channel and produces an
assistant-ui `ExternalStoreRuntime`. This is the bridge between T3's wire
protocol and assistant-ui's `ThreadMessageLike[]`.

T4 does NOT yet render the UI — that is T5. T4 makes the runtime available
via `<AssistantRuntimeProvider>` so that T5 can drop in `<Thread />`.

## Files to Create

```
experiments/agent-shell/web/runtime/
├── types.ts                  (ThreadMessage, ToolCallDisplay, AG-UI imports)
├── reducer.ts                (AG-UI event → ThreadMessage[] state update)
└── useAgentShellRuntime.ts   (hook: SSE + reducer + useExternalStoreRuntime)
```

## Files to Modify

- `experiments/agent-shell/web/main.tsx` — wrap the existing `<App/>` in
  `<AssistantRuntimeProvider runtime={runtime}>` once T4 lands; pass
  through a `sessionId` (created on demand via a startup `POST
  /api/sessions` call — T6 owns the actual UX, but T4 needs *some* way to
  obtain a session id; for T4 a simple useEffect on mount that calls
  `POST /api/sessions { cwd: "<env or hardcoded for dev>" }` is fine).
- `experiments/agent-shell/web/App.tsx` — wire the runtime; T5 will
  replace the placeholder body with the actual `<Thread/>`.

## Implementation Steps

1. `types.ts`:
   - Re-export AG-UI event types from `~shared/agui-types.ts`.
   - Define internal `ThreadMessage` and `ToolCallDisplay` per TD §6.2.
2. `reducer.ts`:
   - Pure function `applyAgUiEvent(state, event) → state`.
   - State shape: `{ messages: ThreadMessage[], isRunning: boolean,
     currentRunId?: string, lastError?: string }`.
   - Implement the 11 reducer rules from TD §6.3.
   - Handle "open assistant message" tracking: a `Custom { name:
     "thinking" }` event arriving without a preceding
     `TextMessageStart` of an assistant message creates an empty
     assistant message and appends thinking — this preserves the case
     where an assistant turn starts with thinking before any text.
3. `useAgentShellRuntime.ts`:
   - On mount, ensure a session exists: call `POST /api/sessions` if no
     `sessionId` is passed; otherwise use the supplied one.
   - Open `EventSource('/api/sessions/:id/events')`; for each `event:`
     line, dispatch into the reducer.
   - Maintain `state.isRunning` from the reducer; mirror to
     `useExternalStoreRuntime`.
   - `onNew(message)` → POST `/api/sessions/:id/messages` with the text
     content; the AG-UI events for the user message will arrive via SSE
     (avoid double-pushing into state — the reducer is the single source
     of truth).
   - `onCancel` → POST `/api/sessions/:id/cancel`.
   - `convertMessage(tm: ThreadMessage) → ThreadMessageLike` per TD §6.4.
   - Return `{ runtime, sessionId, error }`. `error` surfaces SSE
     reconnect failures so the UI can show a banner.
4. SSE robustness:
   - On `EventSource` `error`, attempt one reconnect after 1s with
     exponential backoff up to 30s. Surface `error` state otherwise.
   - On `RunError` event, set `state.lastError` and clear after 5s.
5. Convert thinking to a `data-thinking` content part (assistant-ui's
   documented `data-*` custom-part convention). The actual rendering
   widget for `data-thinking` lives in T5.

## Acceptance Criteria

- [ ] `bun run check` passes.
- [ ] `bun run lint` passes.
- [ ] After mount, the hook creates (or reuses) a session and opens an
      SSE stream; the React DevTools (or a temporary `console.log`)
      shows `state.messages` updating as events arrive.
- [ ] Calling `runtime.thread.append(...)` (or wrapping a temporary
      `<button onClick={() => runtime.thread.append({ role:"user",
      content:[{type:"text",text:"hi"}] })}>`) results in an
      `onNew` callback firing, a `POST /api/sessions/:id/messages` going
      out, and SSE events flowing back into state.
- [ ] An `EventSource` disconnect (kill the backend, restart) results in
      a recovery: the hook surfaces `error` then re-establishes a
      connection.
- [ ] Reducer unit test (Bun test): replay a fixture sequence of AG-UI
      events synthesized by hand (one user msg + one assistant msg
      with one thinking + one tool call + result + RunFinished) and
      assert the final `state.messages` shape matches expectations.

## Validation Commands

```bash
cd experiments/agent-shell
bun run check
bun run lint
bun test web/runtime/reducer.test.ts    # if reducer test is implemented
bun run dev &
# In a browser: open http://localhost:5180; check DevTools console for
# logged AG-UI events (T5 will replace logs with real UI).
```

## Notes

- Verify the assistant-ui ExternalStoreRuntime API one more time before
  starting (`WebFetch
  https://www.assistant-ui.com/docs/runtimes/custom/external-store`); the
  TD's transcription is current as of the spec phase but the library
  evolves.
- If the latest assistant-ui rev requires `isRunning` to be a setter as
  well as a value, mirror it via a `useState`. The TD assumes `isRunning`
  is just a boolean prop derived from reducer state; verify.

## Out of Scope (T5+)

- Visual rendering of messages, thinking, tool cards (T5).
- The composer UI (T6).
