// Reducer unit tests — synthetic AG-UI event sequences exercising:
//   • text-only message
//   • tool-call-only message (empty TextMessage envelope, Rule B)
//   • thinking-only segment
//   • interleaved text + tool + text (source-order preservation —
//     VIB-102 round-1 review fix #1)
//   • cancel sequence  → status: incomplete/cancelled (review fix #2)
//   • RunError mid-turn → status: incomplete/error      (review fix #2)
//   • idempotent TextMessageStart (SSE replay)
//   • session-init carve-out (no spurious isRunning flip on first connect)
//   • defensive drops of orphan content/args/result events

import { describe, expect, it } from 'bun:test';
import { applyAgUiEvent, initialState } from '../web/runtime/reducer.ts';
import type {
  AgUiEvent,
  AssistantMessage,
  AssistantPart,
  RuntimeState,
  TextPart,
  ThinkingPart,
} from '../web/runtime/types.ts';

function reduce(events: AgUiEvent[], from: RuntimeState = initialState): RuntimeState {
  return events.reduce(
    (s, e) => applyAgUiEvent(s, e),
    from as RuntimeState,
  );
}

function assistantById(state: RuntimeState, id: string): AssistantMessage {
  const m = state.messages.find((x) => x.id === id);
  if (!m || m.role !== 'assistant') {
    throw new Error(`expected assistant message ${id}, got ${JSON.stringify(m)}`);
  }
  return m;
}

function textParts(parts: AssistantPart[]): TextPart[] {
  return parts.filter((p): p is TextPart => p.type === 'text');
}

describe('applyAgUiEvent — text-only assistant message', () => {
  it('produces a user bubble + assistant bubble with one text part and complete status', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'u1', role: 'user' },
      { type: 'TextMessageContent', messageId: 'u1', delta: 'list files' },
      { type: 'TextMessageEnd', messageId: 'u1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: "I'll list " },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'them.' },
      { type: 'TextMessageEnd', messageId: 'a1' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);

    expect(state.isRunning).toBe(false);
    expect(state.currentRunId).toBeUndefined();
    expect(state.messages).toHaveLength(2);

    const user = state.messages[0];
    expect(user?.role).toBe('user');
    if (user?.role === 'user') expect(user.text).toBe('list files');

    const a = assistantById(state, 'a1');
    // Two consecutive text deltas → one text part (extend, not new).
    expect(a.parts).toHaveLength(1);
    expect(a.parts[0]).toEqual({ type: 'text', text: "I'll list them." });
    expect(a.status).toEqual({ type: 'complete', reason: 'stop' });
  });
});

describe('applyAgUiEvent — tool-call-only assistant message (Rule B)', () => {
  it('produces an assistant bubble with zero text parts and one tool-call part', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      // Rule B: zero TextMessageContent events between Start and End.
      { type: 'ToolCallStart', toolCallId: 'tc1', toolCallName: 'Bash', parentMessageId: 'a1' },
      { type: 'ToolCallArgs', toolCallId: 'tc1', delta: '{"command"' },
      { type: 'ToolCallArgs', toolCallId: 'tc1', delta: ':"ls"}' },
      { type: 'ToolCallEnd', toolCallId: 'tc1' },
      { type: 'ToolCallResult', toolCallId: 'tc1', content: 'file1\nfile2\n', role: 'tool' },
      { type: 'TextMessageEnd', messageId: 'a1' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);

    expect(state.messages).toHaveLength(1);
    const a = assistantById(state, 'a1');
    expect(textParts(a.parts)).toEqual([]);
    expect(a.parts).toHaveLength(1);
    expect(a.parts[0]).toEqual({
      type: 'tool-call',
      toolCallId: 'tc1',
      toolCallName: 'Bash',
      argsJson: '{"command":"ls"}',
      result: 'file1\nfile2\n',
    });
    expect(a.status).toEqual({ type: 'complete', reason: 'stop' });
  });
});

describe('applyAgUiEvent — thinking-only segment', () => {
  it('produces an assistant bubble with one thinking part and complete status', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'Let me ' } },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'consider…' } },
      { type: 'TextMessageEnd', messageId: 'a1' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);

    const a = assistantById(state, 'a1');
    // Two consecutive thinking deltas → one thinking part (extend).
    expect(a.parts).toHaveLength(1);
    expect(a.parts[0]).toEqual({ type: 'thinking', thinking: 'Let me consider…' });
    expect(a.status).toEqual({ type: 'complete', reason: 'stop' });
  });

  it('lazy-creates an assistant message if thinking arrives before any TextMessageStart (defensive)', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'Hmm' } },
    ]);
    expect(state.messages).toHaveLength(1);
    const a = assistantById(state, 'a1');
    expect(a.parts).toEqual([{ type: 'thinking', thinking: 'Hmm' }]);
    expect(a.status).toEqual({ type: 'running' });
  });
});

describe('applyAgUiEvent — interleaved text + tool + text (review fix #1: source order)', () => {
  it('preserves source order: [text-A, tool, text-B] becomes 3 parts in that order', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'I will use a tool. ' },
      { type: 'ToolCallStart', toolCallId: 'tc1', toolCallName: 'Bash', parentMessageId: 'a1' },
      { type: 'ToolCallArgs', toolCallId: 'tc1', delta: '{"command":"ls"}' },
      { type: 'ToolCallEnd', toolCallId: 'tc1' },
      { type: 'ToolCallResult', toolCallId: 'tc1', content: 'a\nb\n', role: 'tool' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'Done.' },
      { type: 'TextMessageEnd', messageId: 'a1' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);

    expect(state.messages).toHaveLength(1);
    const a = assistantById(state, 'a1');
    // 3 ordered parts: text("I will use a tool. ") → tool → text("Done.")
    expect(a.parts).toHaveLength(3);
    expect(a.parts[0]).toEqual({ type: 'text', text: 'I will use a tool. ' });
    expect(a.parts[1]).toMatchObject({
      type: 'tool-call',
      toolCallId: 'tc1',
      toolCallName: 'Bash',
      argsJson: '{"command":"ls"}',
      result: 'a\nb\n',
    });
    expect(a.parts[2]).toEqual({ type: 'text', text: 'Done.' });
    expect(a.status).toEqual({ type: 'complete', reason: 'stop' });
  });

  it('preserves [text, thinking, tool, thinking, text] order across all kinds', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'Hi.' },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'plan' } },
      { type: 'ToolCallStart', toolCallId: 'tc1', toolCallName: 'Bash', parentMessageId: 'a1' },
      { type: 'ToolCallEnd', toolCallId: 'tc1' },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'review' } },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'Done.' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);

    const a = assistantById(state, 'a1');
    expect(a.parts.map((p) => p.type)).toEqual([
      'text',
      'thinking',
      'tool-call',
      'thinking',
      'text',
    ]);
    expect((a.parts[0] as TextPart).text).toBe('Hi.');
    expect((a.parts[1] as ThinkingPart).thinking).toBe('plan');
    expect((a.parts[3] as ThinkingPart).thinking).toBe('review');
    expect((a.parts[4] as TextPart).text).toBe('Done.');
  });
});

describe('applyAgUiEvent — cancel sequence (review fix #2: status semantics)', () => {
  it('flips isRunning=false and marks the in-flight assistant message incomplete/cancelled', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'partial…' },
      { type: 'Custom', name: 'run_cancelled', value: { runId: 'r1' } },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'cancelled' } },
    ]);

    expect(state.isRunning).toBe(false);
    const a = assistantById(state, 'a1');
    expect(textParts(a.parts)[0]?.text).toBe('partial…');
    // Review fix #2: cancel maps to assistant-ui's incomplete/cancelled,
    // NOT complete/unknown.
    expect(a.status).toEqual({ type: 'incomplete', reason: 'cancelled' });
  });
});

describe('applyAgUiEvent — RunError (review fix #2: status semantics)', () => {
  it('clears isRunning, sets lastError, AND marks the in-flight assistant message incomplete/error', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'half…' },
      { type: 'RunError', message: 'spawn_failed: ENOENT', code: 'spawn_failed' },
    ]);

    expect(state.isRunning).toBe(false);
    expect(state.currentRunId).toBeUndefined();
    expect(state.lastError).toBe('spawn_failed: ENOENT');
    const a = assistantById(state, 'a1');
    expect(textParts(a.parts)[0]?.text).toBe('half…');
    // Review fix #2: previously the message stayed `running` while
    // thread.isRunning was false — convertMessage would report
    // status:'running' on a turn that died. Now incomplete/error.
    expect(a.status).toEqual({
      type: 'incomplete',
      reason: 'error',
      error: 'spawn_failed: ENOENT',
    });
  });

  it('clears lastError when a new real RunStarted arrives (successful retry)', () => {
    const after = reduce(
      [{ type: 'RunStarted', threadId: 't1', runId: 'r2' }],
      { ...initialState, lastError: 'previous failure' },
    );
    expect(after.lastError).toBeUndefined();
    expect(after.isRunning).toBe(true);
    expect(after.currentRunId).toBe('r2');
  });
});

describe('applyAgUiEvent — Rule C (TextMessageEnd is NOT message-finished)', () => {
  it('status stays running after TextMessageEnd until RunFinished arrives', () => {
    const beforeFinish = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'hi' },
      { type: 'TextMessageEnd', messageId: 'a1' },
    ]);
    expect(assistantById(beforeFinish, 'a1').status).toEqual({ type: 'running' });
    expect(beforeFinish.isRunning).toBe(true);

    const afterFinish = applyAgUiEvent(beforeFinish, {
      type: 'RunFinished',
      runId: 'r1',
      outcome: { type: 'success' },
    });
    expect(assistantById(afterFinish, 'a1').status).toEqual({
      type: 'complete',
      reason: 'stop',
    });
    expect(afterFinish.isRunning).toBe(false);
  });
});

describe('applyAgUiEvent — idempotent Start (SSE replay)', () => {
  it('duplicate TextMessageStart for the same id is a no-op', () => {
    const once = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'one' },
    ]);
    const twice = applyAgUiEvent(once, {
      type: 'TextMessageStart',
      messageId: 'a1',
      role: 'assistant',
    });
    expect(twice.messages).toHaveLength(1);
    expect(textParts(assistantById(twice, 'a1').parts)[0]?.text).toBe('one');
  });
});

describe('applyAgUiEvent — session-init replay carve-out', () => {
  it('does NOT flip isRunning on RunStarted{runId:"session-init"}', () => {
    const state = applyAgUiEvent(initialState, {
      type: 'RunStarted',
      threadId: 't1',
      runId: 'session-init',
    });
    expect(state.isRunning).toBe(false);
    expect(state.currentRunId).toBe('session-init');
  });

  it('still flips isRunning on a real turn-* RunStarted that follows', () => {
    const after = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'session-init' },
      { type: 'RunStarted', threadId: 't1', runId: 'turn-1' },
    ]);
    expect(after.isRunning).toBe(true);
    expect(after.currentRunId).toBe('turn-1');
  });

  it('preserves lastError across session-init replay (channel_lost banner)', () => {
    const seeded: RuntimeState = { ...initialState, lastError: 'channel_lost' };
    const state = applyAgUiEvent(seeded, {
      type: 'RunStarted',
      threadId: 't1',
      runId: 'session-init',
    });
    expect(state.lastError).toBe('channel_lost');
  });
});

describe('applyAgUiEvent — defensive drops', () => {
  it('TextMessageContent with no matching message is a no-op', () => {
    const state = applyAgUiEvent(initialState, {
      type: 'TextMessageContent',
      messageId: 'ghost',
      delta: 'x',
    });
    expect(state).toEqual(initialState);
  });

  it('ToolCallArgs / ToolCallResult with unknown toolCallId are no-ops', () => {
    const a = applyAgUiEvent(initialState, {
      type: 'ToolCallArgs',
      toolCallId: 'ghost',
      delta: 'x',
    });
    const b = applyAgUiEvent(a, {
      type: 'ToolCallResult',
      toolCallId: 'ghost',
      content: 'y',
      role: 'tool',
    });
    expect(b).toEqual(initialState);
  });
});

describe('applyAgUiEvent — VIB-130 currentRunHasContent flag', () => {
  // Anchors the activity-indicator visibility contract (`App.tsx`'s
  // `showThinking = isRunning && !currentRunHasContent`). The reducer
  // must:
  //   1. Initialise `currentRunHasContent` to `false`.
  //   2. Reset it to `false` on every real `RunStarted`.
  //   3. Preserve it across a `session-init` replay (matching the
  //      `isRunning` carve-out).
  //   4. Flip it to `true` on the first assistant text delta, the first
  //      tool-call start, and the first thinking delta of the run —
  //      whichever lands first.
  //   5. Treat the user-echo `TextMessageContent` as NOT content (the
  //      indicator should still be on while the agent ramps up).

  it('initial state has currentRunHasContent === false', () => {
    expect(initialState.currentRunHasContent).toBe(false);
  });

  it('is false right after RunStarted with no assistant content yet', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
    ]);
    expect(state.isRunning).toBe(true);
    expect(state.currentRunHasContent).toBe(false);
  });

  it('stays false through user-echo TextMessageContent', () => {
    // The user-echo is the wire's record of what the user sent; it is
    // NOT assistant output and must not flip the indicator off early.
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'u1', role: 'user' },
      { type: 'TextMessageContent', messageId: 'u1', delta: 'hello' },
      { type: 'TextMessageEnd', messageId: 'u1' },
    ]);
    expect(state.currentRunHasContent).toBe(false);
  });

  it('flips to true on first assistant TextMessageContent', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'hi' },
    ]);
    expect(state.currentRunHasContent).toBe(true);
  });

  it('flips to true on first ToolCallStart', () => {
    // Tool-call-only assistant messages (Rule B) must also turn the
    // indicator off — the agent has clearly started doing work.
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      {
        type: 'ToolCallStart',
        toolCallId: 'tc1',
        toolCallName: 'Bash',
        parentMessageId: 'a1',
      },
    ]);
    expect(state.currentRunHasContent).toBe(true);
  });

  it('flips to true on first Custom{thinking} delta', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      {
        type: 'Custom',
        name: 'thinking',
        value: { messageId: 'a1', delta: 'pondering' },
      },
    ]);
    expect(state.currentRunHasContent).toBe(true);
  });

  it('resets to false on next real RunStarted (multi-turn — VIB-130 core)', () => {
    // This is the original VIB-130 bug: after turn 1's assistant message
    // landed in state.messages with content, the previous tail-walk
    // predicate read `true` at the moment turn 2's RunStarted dispatched
    // (before turn 2's user-TMS arrived), so the indicator was hidden
    // for what should have been the visible window of turn 2.
    const afterTurn1 = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'u1', role: 'user' },
      { type: 'TextMessageContent', messageId: 'u1', delta: 'hi' },
      { type: 'TextMessageEnd', messageId: 'u1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'hello' },
      { type: 'TextMessageEnd', messageId: 'a1' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);
    // After turn 1, isRunning is false. The flag's value at this point
    // is irrelevant for the indicator (it's gated on isRunning) — it
    // happens to be `true` because the run produced text. Verify that
    // nothing prematurely flips it back.
    expect(afterTurn1.isRunning).toBe(false);
    expect(afterTurn1.currentRunHasContent).toBe(true);

    // Turn 2 begins. The reducer MUST reset the flag here so the
    // indicator re-arms.
    const turn2Started = applyAgUiEvent(afterTurn1, {
      type: 'RunStarted',
      threadId: 't1',
      runId: 'r2',
    });
    expect(turn2Started.isRunning).toBe(true);
    expect(turn2Started.currentRunId).toBe('r2');
    expect(turn2Started.currentRunHasContent).toBe(false);

    // Turn 2's first assistant content delta flips it back on.
    const turn2Streaming = reduce(
      [
        { type: 'TextMessageStart', messageId: 'u2', role: 'user' },
        { type: 'TextMessageContent', messageId: 'u2', delta: 'again' },
        { type: 'TextMessageEnd', messageId: 'u2' },
        { type: 'TextMessageStart', messageId: 'a2', role: 'assistant' },
        { type: 'TextMessageContent', messageId: 'a2', delta: 'world' },
      ],
      turn2Started,
    );
    expect(turn2Streaming.currentRunHasContent).toBe(true);
  });

  it('preserves the flag across a session-init replay (matches isRunning carve-out)', () => {
    // SSE reconnect replays a synthetic `RunStarted{runId:"session-init"}`.
    // It must NOT clobber the per-run flag — symmetric with the
    // `isRunning` carve-out (otherwise a reconnect mid-turn would flash
    // the indicator back on).
    const mid = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'hi' },
    ]);
    expect(mid.currentRunHasContent).toBe(true);
    const afterReplay = applyAgUiEvent(mid, {
      type: 'RunStarted',
      threadId: 't1',
      runId: 'session-init',
    });
    expect(afterReplay.isRunning).toBe(true);
    expect(afterReplay.currentRunHasContent).toBe(true);
  });
});

describe('applyAgUiEvent — repeated RunFinished is idempotent', () => {
  // Defensive: the emitter de-dupes terminal events, but a
  // backend-reload race could conceivably double-emit. The reducer
  // should not corrupt status if a second RunFinished arrives.
  it('second RunFinished does not flip a complete message back to running', () => {
    const once = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'hi' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);
    expect(assistantById(once, 'a1').status).toEqual({
      type: 'complete',
      reason: 'stop',
    });
    const twice = applyAgUiEvent(once, {
      type: 'RunFinished',
      runId: 'r1',
      outcome: { type: 'cancelled' },
    });
    // setLastRunningAssistantStatus only updates messages with
    // status.type === 'running'; the already-complete message is
    // untouched.
    expect(assistantById(twice, 'a1').status).toEqual({
      type: 'complete',
      reason: 'stop',
    });
  });

  // VIB-129 round-1 review (BLOCKER finding 1): the warm-reconnect path
  // re-emits `RunStarted` + `lastTurn.terminalEvent` over an already-
  // populated reducer. These tests prove the reducer is robust to that
  // sequence — no duplicated text, no stale-error overrides — which is
  // why the route's two-mode design (full-replay vs minimal-replay)
  // works without a frontend reducer reset on warm reconnect.
  describe('warm-reconnect idempotency over already-populated reducer', () => {
    function buildPopulatedState(): RuntimeState {
      return reduce([
        { type: 'RunStarted', threadId: 's', runId: 'turn-1' },
        { type: 'TextMessageStart', messageId: 'm-1', role: 'assistant' },
        {
          type: 'TextMessageContent',
          messageId: 'm-1',
          delta: 'hello world',
        },
        { type: 'TextMessageEnd', messageId: 'm-1' },
        {
          type: 'RunFinished',
          threadId: 's',
          runId: 'turn-1',
          outcome: { type: 'success' },
        },
      ]);
    }

    it('warm reconnect (RunStarted + RunFinished re-emit) is idempotent for completed turns', () => {
      const populated = buildPopulatedState();
      // Simulate VIB-108 warm-reconnect minimal replay over the
      // existing state.
      const reconnected = reduce(
        [
          { type: 'RunStarted', threadId: 's', runId: 'turn-1' },
          {
            type: 'RunFinished',
            threadId: 's',
            runId: 'turn-1',
            outcome: { type: 'success' },
          },
        ],
        populated,
      );
      // Messages array unchanged — no duplicate user/assistant bubble,
      // no extra text part appended.
      expect(reconnected.messages).toEqual(populated.messages);
      // Both states converge on `isRunning = false`.
      expect(reconnected.isRunning).toBe(false);
      expect(reconnected.currentRunId).toBeUndefined();
      // Assistant message text content is preserved.
      const m = assistantById(reconnected, 'm-1');
      const txt = textParts(m.parts).map((p) => p.text).join('');
      expect(txt).toBe('hello world');
    });

    it('__resetForReplay wipes everything to initialState (VIB-129 cold restore)', () => {
      const populated = buildPopulatedState();
      expect(populated.messages.length).toBeGreaterThan(0);
      const reset = applyAgUiEvent(populated, { type: '__resetForReplay' });
      expect(reset).toEqual(initialState);
    });
  });
});
