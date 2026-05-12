import { describe, expect, it } from 'bun:test';
import { Emitter } from '../server/agui.ts';
import type { ParsedLine } from '../server/parser.ts';
import type { AgUiEvent } from '../shared/agui-types.ts';

function makeEmitter(modelContextWindow = 200_000) {
  const events: AgUiEvent[] = [];
  const emitter = new Emitter({
    threadId: 'thread-1',
    runId: 'run-1',
    sink: (ev) => events.push(ev),
    modelContextWindow,
  });
  return { emitter, events };
}

const lines = (...xs: ParsedLine[]): ParsedLine[] => xs;

describe('Emitter — stream_event partial mode', () => {
  it('emits TextMessageStart/Content/End around text deltas keyed on (msg-id, index)', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_001' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Hi' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: ' there' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      { type: 'stream_event', event: { type: 'message_stop' } },
    )) {
      emitter.emit(line);
    }
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'TextMessageContent',
      'TextMessageContent',
      'TextMessageEnd',
    ]);
    const start = events[0] as Extract<AgUiEvent, { type: 'TextMessageStart' }>;
    expect(start.messageId).toBe('msg_001');
    expect(start.role).toBe('assistant');
    const content1 = events[1] as Extract<
      AgUiEvent,
      { type: 'TextMessageContent' }
    >;
    expect(content1.delta).toBe('Hi');
    expect(content1.messageId).toBe('msg_001');
  });

  it('emits ToolCallStart/Args/End for a tool_use block', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_002' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tc-1', name: 'Bash' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"command":' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '"ls"}' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
    )) {
      emitter.emit(line);
    }
    // Tool-only message still gets a `TextMessageStart` so the reducer can
    // attach the tool call to the host (TD §6.3 reducer contract). The
    // bracketing `TextMessageEnd` would arrive on `message_stop` — not
    // sent in this test.
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'ToolCallStart',
      'ToolCallArgs',
      'ToolCallArgs',
      'ToolCallEnd',
    ]);
    const tmStart = events[0] as Extract<
      AgUiEvent,
      { type: 'TextMessageStart' }
    >;
    expect(tmStart.messageId).toBe('msg_002');
    expect(tmStart.role).toBe('assistant');
    const tcStart = events[1] as Extract<AgUiEvent, { type: 'ToolCallStart' }>;
    expect(tcStart.toolCallId).toBe('tc-1');
    expect(tcStart.toolCallName).toBe('Bash');
    expect(tcStart.parentMessageId).toBe('msg_002');
  });

  it('routes thinking_delta to Custom { name: "thinking" }', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_003' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Plan: list files.' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
    )) {
      emitter.emit(line);
    }
    // Thinking opens the host (so the reducer can attach Custom-by-id);
    // closing TextMessageEnd would arrive on `message_stop`.
    expect(events.map((e) => e.type)).toEqual(['TextMessageStart', 'Custom']);
    const c = events[1] as Extract<AgUiEvent, { type: 'Custom' }>;
    expect(c.name).toBe('thinking');
    expect(c.value).toEqual({
      messageId: 'msg_003',
      delta: 'Plan: list files.',
    });
  });

  it('does not double-emit when partial deltas are followed by a full assistant line for the same id', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_004' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Hi there' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      // Full assistant line arrives after the deltas — must be a no-op.
      {
        type: 'assistant',
        message: {
          id: 'msg_004',
          content: [{ type: 'text', text: 'Hi there' }],
        },
      },
    )) {
      emitter.emit(line);
    }
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'TextMessageContent',
      'TextMessageEnd',
    ]);
  });
});

describe('Emitter — host-id alignment (VIB-101 round-1 finding 3)', () => {
  it('text host id matches ToolCallStart.parentMessageId and Custom thinking messageId', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_a1' } },
      },
      // Block 0: text
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'I will list.' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      // Block 1: thinking
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'thinking' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'thinking_delta', thinking: 'Thinking...' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
      // Block 2: tool_use
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 2,
          content_block: { type: 'tool_use', id: 'tc-1', name: 'Bash' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 2,
          delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 2 } },
      { type: 'stream_event', event: { type: 'message_stop' } },
    )) {
      emitter.emit(line);
    }
    const start = events.find((e) => e.type === 'TextMessageStart')!;
    const startMsgId = (start as Extract<AgUiEvent, { type: 'TextMessageStart' }>)
      .messageId;
    expect(startMsgId).toBe('msg_a1');

    const thinking = events.find((e) => e.type === 'Custom')!;
    expect(
      (thinking as Extract<AgUiEvent, { type: 'Custom' }>).value,
    ).toEqual({ messageId: 'msg_a1', delta: 'Thinking...' });

    const toolStart = events.find((e) => e.type === 'ToolCallStart')!;
    expect(
      (toolStart as Extract<AgUiEvent, { type: 'ToolCallStart' }>)
        .parentMessageId,
    ).toBe('msg_a1');

    // Multiple text blocks under the same host produce ONE assistant
    // message bracketed by Start/End — no spurious extra messages.
    expect(events.filter((e) => e.type === 'TextMessageStart')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'TextMessageEnd')).toHaveLength(1);
  });

  it('multi text block message emits ONE TextMessageStart/End with the host id', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_b1' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'first' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'second' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
      { type: 'stream_event', event: { type: 'message_stop' } },
    )) {
      emitter.emit(line);
    }
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'TextMessageContent',
      'TextMessageContent',
      'TextMessageEnd',
    ]);
    const ids = new Set(
      events.map((e) => {
        if (e.type === 'TextMessageStart') return e.messageId;
        if (e.type === 'TextMessageContent') return e.messageId;
        if (e.type === 'TextMessageEnd') return e.messageId;
        return undefined;
      }),
    );
    expect(ids).toEqual(new Set(['msg_b1']));
  });

  it('opens a TextMessageStart host even for a tool-only message (round-2 finding 2)', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_to1' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tc-to1', name: 'Read' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      { type: 'stream_event', event: { type: 'message_stop' } },
    )) {
      emitter.emit(line);
    }
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'ToolCallStart',
      'ToolCallEnd',
      'TextMessageEnd',
    ]);
    expect(
      (events[0] as Extract<AgUiEvent, { type: 'TextMessageStart' }>).messageId,
    ).toBe('msg_to1');
    expect(
      (events[1] as Extract<AgUiEvent, { type: 'ToolCallStart' }>)
        .parentMessageId,
    ).toBe('msg_to1');
  });

  it('opens host even for a thinking-only message (round-2 finding 2)', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_th1' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'pondering' },
        },
      },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      { type: 'stream_event', event: { type: 'message_stop' } },
    )) {
      emitter.emit(line);
    }
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'Custom',
      'TextMessageEnd',
    ]);
    const start = events[0] as Extract<AgUiEvent, { type: 'TextMessageStart' }>;
    expect(start.messageId).toBe('msg_th1');
    expect(
      (events[1] as Extract<AgUiEvent, { type: 'Custom' }>).value,
    ).toEqual({ messageId: 'msg_th1', delta: 'pondering' });
  });
});

describe('Emitter — whole-message mode', () => {
  it('unrolls a full assistant line into Start/Content/End and ToolCall* events', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'assistant',
      message: {
        id: 'msg_w1',
        content: [
          { type: 'text', text: 'I will list the files.' },
          {
            type: 'tool_use',
            id: 'tc-w1',
            name: 'Bash',
            input: { command: 'ls' },
          },
        ],
      },
    });
    // Source order is preserved — text-then-tool means we emit
    // TextMessageStart, the text content, the tool call (start/args/end)
    // INLINE, then close the host with TextMessageEnd.
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'TextMessageContent',
      'ToolCallStart',
      'ToolCallArgs',
      'ToolCallEnd',
      'TextMessageEnd',
    ]);
    const args = events[3] as Extract<AgUiEvent, { type: 'ToolCallArgs' }>;
    expect(args.delta).toBe('{"command":"ls"}');
  });

  it('preserves source order for interleaved text/tool/text whole-message content (round-2 finding 3)', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'assistant',
      message: {
        id: 'msg_io1',
        content: [
          { type: 'text', text: 'A' },
          {
            type: 'tool_use',
            id: 'tc-io1',
            name: 'Bash',
            input: { command: 'ls' },
          },
          { type: 'text', text: 'B' },
        ],
      },
    });
    // The "A" delta must come BEFORE the tool call, and "B" AFTER it —
    // the old text-then-tool bucketing collapsed both texts to "AB" and
    // moved the tool to the end, losing positional information.
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'TextMessageContent',
      'ToolCallStart',
      'ToolCallArgs',
      'ToolCallEnd',
      'TextMessageContent',
      'TextMessageEnd',
    ]);
    const deltaA = events[1] as Extract<
      AgUiEvent,
      { type: 'TextMessageContent' }
    >;
    expect(deltaA.delta).toBe('A');
    const deltaB = events[5] as Extract<
      AgUiEvent,
      { type: 'TextMessageContent' }
    >;
    expect(deltaB.delta).toBe('B');
  });

  it('opens host for a whole-message tool-only assistant line (round-2 finding 2)', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'assistant',
      message: {
        id: 'msg_wto1',
        content: [
          {
            type: 'tool_use',
            id: 'tc-wto1',
            name: 'Bash',
            input: {},
          },
        ],
      },
    });
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'ToolCallStart',
      'ToolCallArgs',
      'ToolCallEnd',
      'TextMessageEnd',
    ]);
    expect(
      (events[1] as Extract<AgUiEvent, { type: 'ToolCallStart' }>)
        .parentMessageId,
    ).toBe('msg_wto1');
  });

  it('emits a Custom thinking event for a whole-message thinking block', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'assistant',
      message: {
        id: 'msg_w2',
        content: [{ type: 'thinking', thinking: 'Considering options...' }],
      },
    });
    // Thinking opens + closes the host so the reducer has a parent
    // assistant message to attach to.
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'Custom',
      'TextMessageEnd',
    ]);
    const c = events[1] as Extract<AgUiEvent, { type: 'Custom' }>;
    expect(c.value).toEqual({
      messageId: 'msg_w2',
      delta: 'Considering options...',
    });
  });
});

describe('Emitter — terminal lines and out-of-band signals', () => {
  it('emits RunFinished{success} on a successful result line', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Hi there',
    });
    expect(events).toEqual([
      {
        type: 'RunFinished',
        runId: 'run-1',
        outcome: { type: 'success' },
      },
    ]);
  });

  it('emits RunError on an error result line', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'result',
      subtype: 'error_max_turns',
      is_error: true,
      result: 'too many turns',
    });
    expect(events).toEqual([
      { type: 'RunError', message: 'too many turns', code: 'error_max_turns' },
    ]);
    expect(emitter.isFinalised()).toBe(true);
  });

  it('cancel() emits run_cancelled + RunFinished{cancelled} and is idempotent', () => {
    const { emitter, events } = makeEmitter();
    emitter.cancel();
    emitter.cancel(); // second call is a no-op
    expect(events.map((e) => e.type)).toEqual(['Custom', 'RunFinished']);
    const finished = events[1] as Extract<AgUiEvent, { type: 'RunFinished' }>;
    expect(finished.outcome).toEqual({ type: 'cancelled' });
  });

  it('cancel() closes any open text/tool blocks before emitting cancellation', () => {
    const { emitter, events } = makeEmitter();
    for (const line of lines(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { id: 'msg_c1' } },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      },
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'partial' },
        },
      },
    )) {
      emitter.emit(line);
    }
    emitter.cancel();
    // After cancel, the open text block must be closed before the cancel
    // pair, so a frontend reducer doesn't leak an unclosed message.
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'TextMessageContent',
      'TextMessageEnd',
      'Custom',
      'RunFinished',
    ]);
  });

  it('subsequent `result` line after cancel() is ignored', () => {
    const { emitter, events } = makeEmitter();
    emitter.cancel();
    emitter.emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
    });
    expect(events.map((e) => e.type)).toEqual(['Custom', 'RunFinished']);
  });

  it('user `tool_result` line emits ToolCallResult', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tc-x',
            content: 'file1\nfile2\n',
          },
        ],
      },
    });
    expect(events).toEqual([
      {
        type: 'ToolCallResult',
        toolCallId: 'tc-x',
        content: 'file1\nfile2\n',
        role: 'tool',
      },
    ]);
  });

  it('coerces array tool_result content into a concatenated text string', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tc-y',
            content: [
              { type: 'text', text: 'hello ' },
              { type: 'text', text: 'world' },
            ],
          },
        ],
      },
    });
    const r = events[0] as Extract<AgUiEvent, { type: 'ToolCallResult' }>;
    expect(r.content).toBe('hello world');
  });

  it('ignores `system` and `rate_limit_event` lines', () => {
    const { emitter, events } = makeEmitter();
    emitter.emit({ type: 'system', subtype: 'init', session_id: 's1' });
    emitter.emit({ type: 'system', subtype: 'status' });
    emitter.emit({ type: 'rate_limit_event' });
    expect(events).toEqual([]);
  });
});

// VIB-149 — Context-usage emission on message_start + result.
describe('Emitter — context_usage Custom event (VIB-149)', () => {
  it('emits context_usage on message_start when the usage blob is present', () => {
    const { emitter, events } = makeEmitter(200_000);
    emitter.emit({
      type: 'stream_event',
      event: {
        type: 'message_start',
        message: {
          id: 'msg-1',
          usage: {
            input_tokens: 100,
            output_tokens: 0,
            cache_read_input_tokens: 50,
          },
        },
      },
    });
    const usage = events.find(
      (e): e is Extract<AgUiEvent, { type: 'Custom' }> =>
        e.type === 'Custom' && e.name === 'context_usage',
    );
    expect(usage).toBeDefined();
    expect(usage?.value).toMatchObject({
      total_tokens: 150,
      model_context_window: 200_000,
    });
  });

  it('emits context_usage on result line before terminal RunFinished', () => {
    const { emitter, events } = makeEmitter(200_000);
    emitter.emit({
      type: 'result',
      subtype: 'success',
      result: 'done',
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: 25,
        cache_read_input_tokens: 10,
      },
    } as ParsedLine);
    const idxUsage = events.findIndex(
      (e) => e.type === 'Custom' && e.name === 'context_usage',
    );
    const idxRunFinished = events.findIndex((e) => e.type === 'RunFinished');
    expect(idxUsage).toBeGreaterThanOrEqual(0);
    expect(idxRunFinished).toBeGreaterThan(idxUsage);
    expect(
      (events[idxUsage] as Extract<AgUiEvent, { type: 'Custom' }>).value,
    ).toMatchObject({
      total_tokens: 185,
    });
  });

  it('does NOT emit context_usage when the usage blob is missing', () => {
    const { emitter, events } = makeEmitter(200_000);
    emitter.emit({
      type: 'stream_event',
      event: {
        type: 'message_start',
        message: { id: 'msg-1' /* no usage */ },
      },
    });
    const usage = events.find(
      (e) => e.type === 'Custom' && e.name === 'context_usage',
    );
    expect(usage).toBeUndefined();
  });
});
