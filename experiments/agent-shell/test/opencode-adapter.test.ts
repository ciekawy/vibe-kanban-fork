// VIB-196 — OpenCode CLI (`opencode`) executor adapter unit tests.
//
// Scope: pure functions (parseModelList shared with agy, line parser
// against real OpenCode 1.15.3 fixtures, terminal close behaviour,
// silent-failure detection) + the listOpencodeModels probe + fallback
// via a stub wrapper. The real `opencode` binary is NOT exercised
// here — that's covered by the manual live smoke (see
// spike-opencode-cli-adapter.md §8 and the comment at the bottom of
// opencode-transcript-MAPPING.md).

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listOpencodeModels,
  OPENCODE_FALLBACK_MODELS,
} from '../server/executor-models.ts';
import {
  synthesiseOpencodeStream,
  synthesiseAguiStreamFromOpencode,
} from '../server/spawn-opencode.ts';
import { makeOpencodeLineParser } from '../server/opencode-transcript.ts';
import type { ParseState } from '../server/event-sources.ts';

afterEach(() => {
  delete process.env.OPENCODE_WRAPPER;
});

function writeStub(script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-stub-'));
  const path = join(dir, 'opencode-stub.sh');
  writeFileSync(path, script, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

function freshState(): ParseState {
  return {
    messageId: 'opencode-test-host',
    messageStarted: false,
    textBlockOpened: false,
    emittedAny: false,
  };
}

function parseAll(line: string): Array<Record<string, unknown>> {
  const parser = makeOpencodeLineParser();
  const state = freshState();
  const dec = new TextDecoder();
  const out: Array<Record<string, unknown>> = [];
  for (const chunk of parser(line, state)) {
    for (const raw of dec.decode(chunk).split('\n')) {
      if (!raw) continue;
      out.push(JSON.parse(raw) as Record<string, unknown>);
    }
  }
  return out;
}

describe('opencode-transcript — line parser', () => {
  it('emits no events for step_start (host opens lazily)', () => {
    const line = JSON.stringify({
      type: 'step_start',
      timestamp: 1,
      sessionID: 'ses_x',
      part: {
        id: 'prt_a',
        messageID: 'msg_a',
        sessionID: 'ses_x',
        type: 'step-start',
      },
    });
    expect(parseAll(line)).toEqual([]);
  });

  it('emits text block triple for a text event', () => {
    const line = JSON.stringify({
      type: 'text',
      timestamp: 1,
      sessionID: 'ses_x',
      part: {
        id: 'prt_b',
        messageID: 'msg_a',
        sessionID: 'ses_x',
        type: 'text',
        text: 'Hello there',
        metadata: { openai: { phase: 'commentary' } },
      },
    });
    const events = parseAll(line);
    // Expected sequence: message_start (lazy), content_block_start{text},
    // content_block_delta{text_delta}, content_block_stop.
    expect(events.length).toBe(4);
    expect(events[0]).toMatchObject({
      type: 'stream_event',
      event: { type: 'message_start' },
    });
    expect(events[1]).toMatchObject({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        content_block: { type: 'text' },
      },
    });
    expect(events[2]).toMatchObject({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'Hello there' },
      },
    });
    expect(events[3]).toMatchObject({
      type: 'stream_event',
      event: { type: 'content_block_stop' },
    });
  });

  it('emits thinking block for a reasoning event', () => {
    const line = JSON.stringify({
      type: 'reasoning',
      timestamp: 1,
      sessionID: 'ses_x',
      part: {
        id: 'prt_c',
        messageID: 'msg_a',
        sessionID: 'ses_x',
        type: 'reasoning',
        text: 'Step 1: consider divisibility...',
      },
    });
    const events = parseAll(line);
    // message_start, content_block_start{thinking}, content_block_delta{thinking_delta}, content_block_stop
    expect(events.length).toBe(4);
    expect(events[1]).toMatchObject({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        content_block: { type: 'thinking' },
      },
    });
    expect(events[2]).toMatchObject({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        delta: { type: 'thinking_delta', thinking: 'Step 1: consider divisibility...' },
      },
    });
  });

  it('emits dispatch triple AND tool_result for an atomic tool_use', () => {
    const line = JSON.stringify({
      type: 'tool_use',
      timestamp: 1,
      sessionID: 'ses_x',
      part: {
        id: 'prt_d',
        messageID: 'msg_a',
        sessionID: 'ses_x',
        type: 'tool',
        tool: 'read',
        callID: 'call_xyz',
        state: {
          status: 'completed',
          input: { filePath: '/tmp/foo' },
          output: 'file contents here',
        },
      },
    });
    const events = parseAll(line);
    // Expected: message_start, content_block_start{tool_use}, content_block_delta{input_json_delta},
    // content_block_stop, user{tool_result}.
    expect(events.length).toBe(5);
    expect(events[1]).toMatchObject({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        content_block: { type: 'tool_use', id: 'call_xyz', name: 'read' },
      },
    });
    expect(events[2]).toMatchObject({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        delta: { type: 'input_json_delta' },
      },
    });
    // partial_json holds JSON.stringify(input)
    const delta = (events[2]!.event as { delta: { partial_json: string } })
      .delta;
    expect(JSON.parse(delta.partial_json)).toEqual({ filePath: '/tmp/foo' });
    expect(events[3]).toMatchObject({
      type: 'stream_event',
      event: { type: 'content_block_stop' },
    });
    expect(events[4]).toMatchObject({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_xyz',
            content: 'file contents here',
          },
        ],
      },
    });
  });

  it('skips tool_use events that are not completed', () => {
    const line = JSON.stringify({
      type: 'tool_use',
      timestamp: 1,
      sessionID: 'ses_x',
      part: {
        type: 'tool',
        tool: 'read',
        callID: 'call_running',
        state: { status: 'running' },
      },
    });
    expect(parseAll(line)).toEqual([]);
  });

  it('stringifies non-string tool output (object → JSON)', () => {
    const line = JSON.stringify({
      type: 'tool_use',
      timestamp: 1,
      sessionID: 'ses_x',
      part: {
        type: 'tool',
        tool: 'list',
        callID: 'call_obj',
        state: {
          status: 'completed',
          input: {},
          output: { count: 3, items: ['a', 'b', 'c'] },
        },
      },
    });
    const events = parseAll(line);
    const userEvent = events.find((e) => e.type === 'user') as {
      message: { content: Array<{ content: string }> };
    };
    expect(userEvent).toBeTruthy();
    expect(JSON.parse(userEvent.message.content[0]!.content)).toEqual({
      count: 3,
      items: ['a', 'b', 'c'],
    });
  });

  it('skips step_finish (terminal close emits message_stop instead)', () => {
    const line = JSON.stringify({
      type: 'step_finish',
      timestamp: 1,
      sessionID: 'ses_x',
      part: {
        id: 'prt_e',
        type: 'step-finish',
        reason: 'stop',
        tokens: { total: 100, input: 80, output: 20, reasoning: 0 },
        cost: 0,
      },
    });
    expect(parseAll(line)).toEqual([]);
  });

  it('skips unknown event types (forward-compat)', () => {
    const line = JSON.stringify({
      type: 'question.asked',
      timestamp: 1,
      sessionID: 'ses_x',
      part: { id: 'prt_q', type: 'question', text: 'Approve this?' },
    });
    expect(parseAll(line)).toEqual([]);
  });

  it('tolerates non-JSON trailing lines (e.g. shell-cwd hint)', () => {
    expect(parseAll('Shell cwd was reset to /tmp')).toEqual([]);
    expect(parseAll('')).toEqual([]);
    expect(parseAll('   ')).toEqual([]);
  });

  it('skips malformed JSON without crashing', () => {
    expect(parseAll('{not json')).toEqual([]);
  });
});

describe('opencode-transcript — fixture regression', () => {
  it('produces tool-card + text events from real multi-tool turn fixture', async () => {
    const path = join(
      import.meta.dir,
      'fixtures',
      'opencode',
      'real-text-tool.jsonl',
    );
    const text = await Bun.file(path).text();
    const parser = makeOpencodeLineParser();
    const state = freshState();
    const dec = new TextDecoder();
    const events: Array<Record<string, unknown>> = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      for (const chunk of parser(line, state)) {
        for (const raw of dec.decode(chunk).split('\n')) {
          if (!raw) continue;
          events.push(JSON.parse(raw) as Record<string, unknown>);
        }
      }
    }
    // The fixture has: step_start, text(commentary), tool_use, step_finish,
    // step_start, text(final_answer), step_finish.
    // Expected synthesised events:
    //   - message_start (lazy, opens once on first content)
    //   - text triple (block_start + delta + block_stop = 3)
    //   - tool_use quadruple (block_start + delta + block_stop + user{tool_result} = 4)
    //   - text triple (no second message_start — already opened)
    // Total = 1 + 3 + 4 + 3 = 11 events.
    expect(events.length).toBe(11);
    // First event is message_start.
    expect(events[0]).toMatchObject({
      type: 'stream_event',
      event: { type: 'message_start' },
    });
    // At least one tool_use content_block_start.
    const toolStart = events.find(
      (e) =>
        e.type === 'stream_event' &&
        (e.event as { type: string; content_block?: { type: string } }).type ===
          'content_block_start' &&
        (e.event as { content_block?: { type: string } }).content_block?.type ===
          'tool_use',
    );
    expect(toolStart).toBeTruthy();
    // At least one tool_result user line.
    const toolResult = events.find((e) => e.type === 'user');
    expect(toolResult).toBeTruthy();
    // State reflects emission.
    expect(state.emittedAny).toBe(true);
    expect(state.messageStarted).toBe(true);
  });

  it('produces thinking + text events from real --thinking fixture', async () => {
    const path = join(
      import.meta.dir,
      'fixtures',
      'opencode',
      'real-thinking.jsonl',
    );
    const text = await Bun.file(path).text();
    const parser = makeOpencodeLineParser();
    const state = freshState();
    const dec = new TextDecoder();
    const events: Array<Record<string, unknown>> = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      for (const chunk of parser(line, state)) {
        for (const raw of dec.decode(chunk).split('\n')) {
          if (!raw) continue;
          events.push(JSON.parse(raw) as Record<string, unknown>);
        }
      }
    }
    // Fixture: step_start, reasoning, text(final_answer), step_finish.
    // Expected: message_start + thinking triple (3) + text triple (3) = 7.
    expect(events.length).toBe(7);
    const thinkingStart = events.find(
      (e) =>
        e.type === 'stream_event' &&
        (e.event as { content_block?: { type: string } }).content_block?.type ===
          'thinking',
    );
    expect(thinkingStart).toBeTruthy();
    const textStart = events.find(
      (e) =>
        e.type === 'stream_event' &&
        (e.event as { content_block?: { type: string } }).content_block?.type ===
          'text',
    );
    expect(textStart).toBeTruthy();
  });
});

describe('synthesiseOpencodeStream — terminal close', () => {
  it('emits result/success when stream had content + exit 0', async () => {
    const lines = [
      JSON.stringify({
        type: 'text',
        timestamp: 1,
        sessionID: 'ses',
        part: { type: 'text', text: 'hi', metadata: {} },
      }),
      '',
    ].join('\n');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(lines));
        controller.close();
      },
    });
    const events: string[] = [];
    const dec = new TextDecoder();
    for await (const chunk of synthesiseAguiStreamFromOpencode({
      stdout: stream,
      exited: Promise.resolve(0),
      stderrTail: () => '',
    })) {
      for (const line of dec.decode(chunk).split('\n')) {
        if (line) events.push(line);
      }
    }
    // Expect: message_start, text-block start/delta/stop, message_stop, result/success
    const result = events.map((e) => JSON.parse(e) as Record<string, unknown>);
    const lastTwo = result.slice(-2);
    expect(lastTwo[0]).toMatchObject({
      type: 'stream_event',
      event: { type: 'message_stop' },
    });
    expect(lastTwo[1]).toMatchObject({
      type: 'result',
      subtype: 'success',
    });
  });

  it('emits result/error when exit 0 but stream was empty (silent failure)', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const events: Array<Record<string, unknown>> = [];
    const dec = new TextDecoder();
    for await (const chunk of synthesiseOpencodeStream({
      stdout: stream,
      messageId: 'opencode-test',
      exited: Promise.resolve(0),
      stderrTail: () => '',
    })) {
      for (const line of dec.decode(chunk).split('\n')) {
        if (line) events.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
    // Only emission is the result/error (silent-failure detection).
    expect(events.length).toBe(1);
    expect(events[0]).toMatchObject({
      type: 'result',
      subtype: 'error',
      is_error: true,
    });
  });

  it('emits result/error on non-zero exit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const events: Array<Record<string, unknown>> = [];
    const dec = new TextDecoder();
    for await (const chunk of synthesiseOpencodeStream({
      stdout: stream,
      messageId: 'opencode-test',
      exited: Promise.resolve(1),
      stderrTail: () => 'opencode: auth failed',
    })) {
      for (const line of dec.decode(chunk).split('\n')) {
        if (line) events.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
    expect(events.at(-1)).toMatchObject({
      type: 'result',
      subtype: 'error',
      is_error: true,
    });
  });

  it('suppresses terminal lines when cancelled', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({
              type: 'text',
              part: { type: 'text', text: 'hi', metadata: {} },
            }) + '\n',
          ),
        );
        controller.close();
      },
    });
    let cancelled = false;
    const events: Array<Record<string, unknown>> = [];
    const dec = new TextDecoder();
    for await (const chunk of synthesiseOpencodeStream({
      stdout: stream,
      messageId: 'opencode-test',
      exited: Promise.resolve(0),
      stderrTail: () => '',
      isCancelled: () => cancelled,
    })) {
      const text = dec.decode(chunk);
      for (const line of text.split('\n')) {
        if (line) events.push(JSON.parse(line) as Record<string, unknown>);
      }
      cancelled = true; // flip after first emission so terminal close is suppressed
    }
    // No result line — cancel suppressed it.
    expect(events.find((e) => e.type === 'result')).toBeUndefined();
  });
});

describe('listOpencodeModels — runtime probe + fallback', () => {
  it('returns probed models (source=probe) when wrapper prints a list with provider/ namespace', async () => {
    const stub = writeStub(
      `#!/usr/bin/env bash\nset -e\nif [[ "$1" == "--list-models" ]]; then\n  echo "openai/gpt-5.4-mini"\n  echo "anthropic/claude-opus-4-7"\n  exit 0\nfi\nexit 99\n`,
    );
    process.env.OPENCODE_WRAPPER = stub;
    const out = await listOpencodeModels();
    expect(out).toEqual([
      { id: 'openai/gpt-5.4-mini', source: 'probe' },
      { id: 'anthropic/claude-opus-4-7', source: 'probe' },
    ]);
  });

  it('returns fallback (source=fallback) when wrapper exits non-zero', async () => {
    const stub = writeStub(`#!/usr/bin/env bash\necho "boom" >&2\nexit 3\n`);
    process.env.OPENCODE_WRAPPER = stub;
    const out = await listOpencodeModels();
    expect(out).toEqual(
      OPENCODE_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' as const })),
    );
  });

  it('returns fallback when wrapper succeeds but emits empty output', async () => {
    const stub = writeStub(`#!/usr/bin/env bash\nexit 0\n`);
    process.env.OPENCODE_WRAPPER = stub;
    const out = await listOpencodeModels();
    expect(out).toEqual(
      OPENCODE_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' as const })),
    );
  });

  it('returns fallback when wrapper binary is missing', async () => {
    process.env.OPENCODE_WRAPPER = '/nonexistent/path/opencode-stub.sh';
    const out = await listOpencodeModels();
    expect(out).toEqual(
      OPENCODE_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' as const })),
    );
  });
});
