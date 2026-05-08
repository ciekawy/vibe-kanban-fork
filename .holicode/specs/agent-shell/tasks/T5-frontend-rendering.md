# T5 — Frontend: message rendering (markdown + thinking + tool placeholder)

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §6.4 |
| Story | STORY-02 (Scenarios 1-3, 5) |
| Type | functional |
| Size | S (1-2 days) |
| Status | active |
| Components | `experiments/agent-shell/web/{App.tsx,components/{MessageList.tsx,ToolCard.tsx,ThinkingDetails.tsx}}` |

## Description

Render the `Thread` UI: user/assistant bubbles with markdown, a
collapsible `<ThinkingDetails>` block for thinking content, and a minimal
`<ToolCard>` for tool calls (name + truncated args + result). The composer
is **not** part of T5 — T6 owns it. T5 may render a placeholder composer
strip or omit it; choose the smaller path.

## Files to Create

```
experiments/agent-shell/web/components/
├── MessageList.tsx           (assistant-ui Thread + custom message parts)
├── ToolCard.tsx              (data-tool-call part renderer)
└── ThinkingDetails.tsx       (data-thinking part renderer)
```

## Files to Modify

- `experiments/agent-shell/web/App.tsx` — replace the Hello-World body
  with: header strip ("agent-shell — session: <id>") + `<MessageList/>`
  + (placeholder composer or leave a `<div>` for T6).

## Implementation Steps

1. Verify the assistant-ui Thread component API (use `WebFetch` against
   `https://www.assistant-ui.com/docs/api-reference/primitives/Thread` if
   uncertain).
2. `MessageList.tsx`: render `<Thread.Root> <Thread.Viewport>
   <Thread.Messages /> </Thread.Viewport> </Thread.Root>` (or the
   equivalent if the API has changed). Pass message components for
   `UserMessage` and `AssistantMessage` slots.
   - User message renders `<ChatMarkdown>` (use `react-markdown` directly
     for v0.1; pull `remark-gfm` if needed for tables/strikethrough).
   - Assistant message:
     - text parts → markdown.
     - `data-thinking` parts → `<ThinkingDetails>`.
     - `data-tool-call` parts → `<ToolCard>`.
     - tool-call results: rendered inline inside `<ToolCard>`.
3. `ThinkingDetails.tsx`: a `<details>` element with `<summary>Thinking</summary>`
   + a small body that re-flows markdown. Default `open=false`. Click toggles.
4. `ToolCard.tsx`: a small `<aside class="tool-card">` with:
   - a header `Tool: <toolCallName>` + a status pill (`pending` while
     awaiting result, `done` after result, `cancelled` on RunFinished
     cancelled).
   - a `<pre>` showing the truncated arguments (≤ 200 chars; full text
     behind a "show more" toggle).
   - if a result is present, a second `<pre>` with the truncated result.
5. Add minimal CSS (or a few Tailwind classes if Tailwind is in T1) for
   visual differentiation: distinct user bubble color, indented tool
   card, smaller thinking-details typography.
6. Auto-scroll: rely on assistant-ui's built-in `Thread.Viewport`
   auto-scroll. If it doesn't track newly added messages reliably, add
   a `useEffect` in `MessageList` to scroll to the bottom on
   `state.messages.length` change.

## Acceptance Criteria

- [ ] `bun run check` passes.
- [ ] `bun run lint` passes.
- [ ] With T1–T4 running and a real `claude` reachable (or
      `AGENT_SHELL_MOCK_FIXTURE` set), opening the page and triggering a
      message (via T6 or a temporary debug button) shows:
  - User bubble appears immediately on send.
  - Assistant bubble materializes incrementally as text deltas arrive.
  - Thinking content appears collapsed by default; clicking expands.
  - Tool calls show a `Tool: <name>` card with truncated args; once the
    tool result arrives, the card shows the result inline.
  - Page auto-scrolls to keep the latest message visible.
- [ ] `MessageList.tsx`, `ToolCard.tsx`, `ThinkingDetails.tsx` together
      are ≤ 250 SLOC.
- [ ] No console errors during a clean run.

## Validation Commands

```bash
cd experiments/agent-shell
bun run check
bun run lint
bun run dev &
# Open http://localhost:5180 in a browser; trigger a message (via the
# composer if T6 is in, else a temporary debug button); observe the
# rendering acceptance criteria.
```

## Notes

- Markdown lib choice: `react-markdown` is the simplest path. Don't pull
  in `@assistant-ui/react-markdown` unless it's required by the Thread
  primitive directly — every dep adds to the SLOC budget pressure.
- Keep the design minimal — this is a PoC. No animations, no avatars, no
  timestamps in v0.1.

## Out of Scope (T6+)

- The composer UI and its wiring (T6).
- Diff viewers, approval cards, todo lists, subagent cards (TD-FOLLOWUPs).
