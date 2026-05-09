// Reducer unit tests — synthetic AG-UI event sequences exercising the four
// canonical shapes per the dispatch prompt:
//   • text-only message
//   • tool-call-only message (empty TextMessage envelope, Rule B)
//   • thinking-only segment
//   • cancel sequence (Custom { run_cancelled } + RunFinished { cancelled })
//
// Plus coverage for the carry-forward rules that aren't obvious from the TD:
//   • Rule A — host-id contract (one host id per assistant turn)
//   • Rule C — `isComplete` flips only on `RunFinished`, not `TextMessageEnd`
//   • Idempotent `TextMessageStart` (handles SSE replay)
//   • RunError surfaces `lastError` and clears `isRunning`

import { describe, expect, it } from 'bun:test';
import { applyAgUiEvent, initialState } from '../web/runtime/reducer.ts';
import type {
  AgUiEvent,
  AssistantMessage,
  RuntimeState,
} from '../web/runtime/types.ts';

function reduce(events: AgUiEvent[], from: RuntimeState = initialState): RuntimeState {
  return events.reduce(
    (s, e) => applyAgUiEvent(s, e),
    from as RuntimeState,
  );
}

function assistantById(
  state: RuntimeState,
  id: string,
): AssistantMessage {
  const m = state.messages.find((x) => x.id === id);
  if (!m || m.role !== 'assistant') {
    throw new Error(`expected assistant message ${id}, got ${JSON.stringify(m)}`);
  }
  return m;
}

describe('applyAgUiEvent — text-only assistant message', () => {
  it('produces a user bubble + assistant bubble with text and isComplete=true after RunFinished', () => {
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
    expect(user?.text).toBe('list files');

    const a = assistantById(state, 'a1');
    expect(a.text).toBe("I'll list them.");
    expect(a.toolCalls).toEqual([]);
    expect(a.thinking).toBeUndefined();
    expect(a.isComplete).toBe(true);
  });
});

describe('applyAgUiEvent — tool-call-only assistant message (Rule B)', () => {
  it('keeps the assistant bubble visible with empty text and a tool call', () => {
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
    // Empty text envelope is valid — bubble survives (Rule B).
    expect(a.text).toBe('');
    expect(a.isComplete).toBe(true);
    expect(a.toolCalls).toHaveLength(1);
    const tc = a.toolCalls[0]!;
    expect(tc.toolCallId).toBe('tc1');
    expect(tc.toolCallName).toBe('Bash');
    expect(tc.argsJson).toBe('{"command":"ls"}');
    expect(tc.result).toBe('file1\nfile2\n');
  });
});

describe('applyAgUiEvent — thinking-only segment (Rule A host id)', () => {
  it('accumulates thinking deltas onto the assistant message identified by Custom.value.messageId', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'Let me ' } },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'consider…' } },
      { type: 'TextMessageEnd', messageId: 'a1' },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'success' } },
    ]);

    const a = assistantById(state, 'a1');
    expect(a.text).toBe('');
    expect(a.thinking).toBe('Let me consider…');
    expect(a.toolCalls).toEqual([]);
    expect(a.isComplete).toBe(true);
  });

  it('lazy-creates an assistant message if thinking arrives before any TextMessageStart (defensive)', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'Hmm' } },
    ]);
    expect(state.messages).toHaveLength(1);
    const a = assistantById(state, 'a1');
    expect(a.thinking).toBe('Hmm');
    expect(a.text).toBe('');
    expect(a.isComplete).toBe(false);
  });
});

describe('applyAgUiEvent — cancel sequence', () => {
  it('flips isRunning=false and marks the in-flight assistant message complete on RunFinished{cancelled}', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'partial…' },
      // Server cancel path emits Custom{run_cancelled} then RunFinished{cancelled}.
      { type: 'Custom', name: 'run_cancelled', value: { runId: 'r1' } },
      { type: 'RunFinished', runId: 'r1', outcome: { type: 'cancelled' } },
    ]);

    expect(state.isRunning).toBe(false);
    const a = assistantById(state, 'a1');
    expect(a.text).toBe('partial…');
    // RunFinished{cancelled} still flips isComplete — the bubble is "done"
    // even though the content is partial. T5 may use the `outcome` to
    // render an "(interrupted)" affordance, but the reducer doesn't track
    // that explicitly in v0.1.
    expect(a.isComplete).toBe(true);
  });
});

describe('applyAgUiEvent — RunError', () => {
  it('clears isRunning, sets lastError, and does NOT mark messages complete', () => {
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
    // RunError leaves the bubble open (isComplete stays false) so the UI
    // can render the partial content with an error banner above the
    // composer; T5/T6 own the actual UX.
    expect(a.isComplete).toBe(false);
  });

  it('clears lastError when a new RunStarted arrives (successful retry)', () => {
    const after = reduce(
      [{ type: 'RunStarted', threadId: 't1', runId: 'r2' }],
      { ...initialState, lastError: 'previous failure' },
    );
    expect(after.lastError).toBeUndefined();
    expect(after.isRunning).toBe(true);
    expect(after.currentRunId).toBe('r2');
  });
});

describe('applyAgUiEvent — interleaved text + tool + thinking (Rule A)', () => {
  it('all events under one assistant turn share the host id and produce a single bubble', () => {
    const state = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'I will use a tool. ' },
      { type: 'Custom', name: 'thinking', value: { messageId: 'a1', delta: 'Plan: ls' } },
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
    expect(a.text).toBe('I will use a tool. Done.');
    expect(a.thinking).toBe('Plan: ls');
    expect(a.toolCalls).toHaveLength(1);
    expect(a.toolCalls[0]!.argsJson).toBe('{"command":"ls"}');
    expect(a.toolCalls[0]!.result).toBe('a\nb\n');
    expect(a.isComplete).toBe(true);
  });
});

describe('applyAgUiEvent — Rule C (TextMessageEnd is NOT message-finished)', () => {
  it('isComplete stays false after TextMessageEnd until RunFinished arrives', () => {
    const beforeFinish = reduce([
      { type: 'RunStarted', threadId: 't1', runId: 'r1' },
      { type: 'TextMessageStart', messageId: 'a1', role: 'assistant' },
      { type: 'TextMessageContent', messageId: 'a1', delta: 'hi' },
      { type: 'TextMessageEnd', messageId: 'a1' },
    ]);
    expect(assistantById(beforeFinish, 'a1').isComplete).toBe(false);
    expect(beforeFinish.isRunning).toBe(true);

    const afterFinish = applyAgUiEvent(beforeFinish, {
      type: 'RunFinished',
      runId: 'r1',
      outcome: { type: 'success' },
    });
    expect(assistantById(afterFinish, 'a1').isComplete).toBe(true);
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
    expect(assistantById(twice, 'a1').text).toBe('one');
  });
});

describe('applyAgUiEvent — session-init replay carve-out', () => {
  // Backend emits a synthetic `RunStarted { runId: "session-init" }` as the
  // FIRST event on every new SSE connection (routes.ts handover replay).
  // It is NOT a real turn start. Without the carve-out the composer would
  // land in a stuck `running` state on every page load.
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
