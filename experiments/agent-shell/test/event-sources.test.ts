// VIB-193 — `EventSource` abstraction unit tests.
//
// Scope: pure-function tests for the JSONL builders, chunkText, the
// transcriptTail discovery loop (stub FS dir-creator with controllable
// timing), the parser → events mapping for agy, and `mergeSources`.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  __resetClaimedDirsForTests,
  blockStopLine,
  chunkText,
  jsonl,
  MAX_DELTA_CHARS,
  mergeSources,
  messageStartLine,
  messageStopLine,
  resultSuccessLine,
  stdoutStreamSource,
  textBlockStartLine,
  textDeltaLine,
  thinkingDeltaLine,
  transcriptTailSource,
  type EventSource,
  type ParseState,
} from '../server/event-sources.ts';
import {
  AGY_TRANSCRIPT_REL_PATH,
  makeAgyLineParser,
} from '../server/agy-transcript.ts';

function decodeAll(chunks: Uint8Array[]): string[] {
  return chunks.map((c) => new TextDecoder().decode(c));
}

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
}

function parseJsonl(lines: Uint8Array[]): unknown[] {
  return decodeAll(lines)
    .flatMap((s) => s.split('\n').filter((l) => l.length > 0))
    .map((l) => JSON.parse(l) as unknown);
}

describe('jsonl line builders', () => {
  it('emits a single trailing newline per JSON record', () => {
    const out = new TextDecoder().decode(jsonl({ a: 1 }));
    expect(out).toBe('{"a":1}\n');
  });

  it('messageStartLine carries the messageId', () => {
    const out = JSON.parse(
      new TextDecoder().decode(messageStartLine('agy-abc')).trim(),
    ) as { type: string; event: { type: string; message: { id: string } } };
    expect(out.type).toBe('stream_event');
    expect(out.event.type).toBe('message_start');
    expect(out.event.message.id).toBe('agy-abc');
  });

  it('thinkingDeltaLine maps to thinking_delta', () => {
    const out = JSON.parse(
      new TextDecoder().decode(thinkingDeltaLine('thoughtful')).trim(),
    ) as { event: { delta: { type: string; thinking: string } } };
    expect(out.event.delta.type).toBe('thinking_delta');
    expect(out.event.delta.thinking).toBe('thoughtful');
  });

  it('textDeltaLine maps to text_delta', () => {
    const out = JSON.parse(
      new TextDecoder().decode(textDeltaLine('visible')).trim(),
    ) as { event: { delta: { type: string; text: string } } };
    expect(out.event.delta.type).toBe('text_delta');
    expect(out.event.delta.text).toBe('visible');
  });
});

describe('chunkText', () => {
  it('yields a single empty chunk for empty input', () => {
    const chunks = [...chunkText('')];
    expect(chunks).toEqual(['']);
  });

  it('passes through a sub-cap string in one chunk', () => {
    const chunks = [...chunkText('hello world')];
    expect(chunks).toEqual(['hello world']);
  });

  it('splits a >MAX_DELTA_CHARS string into multiple chunks, none above the cap', () => {
    const text = 'x'.repeat(MAX_DELTA_CHARS * 2 + 5);
    const chunks = [...chunkText(text)];
    expect(chunks.length).toBe(3);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(MAX_DELTA_CHARS);
    expect(chunks.join('')).toBe(text);
  });
});

describe('stdoutStreamSource', () => {
  it('forwards every non-empty stream chunk', async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('a'));
        controller.enqueue(enc.encode('bc'));
        controller.close();
      },
    });
    const src = stdoutStreamSource({ stdout: stream });
    const got = await collect(src.stream);
    expect(decodeAll(got).join('')).toBe('abc');
  });

  it('skips zero-byte chunks', async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(0));
        controller.enqueue(enc.encode('x'));
        controller.close();
      },
    });
    const src = stdoutStreamSource({ stdout: stream });
    const got = await collect(src.stream);
    expect(got.length).toBe(1);
    expect(decodeAll(got).join('')).toBe('x');
  });
});

describe('agy parseLine (makeAgyLineParser) — VIB-194 full event mapping', () => {
  const baseState = (): ParseState => ({
    messageId: 'agy-test',
    messageStarted: false,
    textBlockOpened: false,
    emittedAny: false,
  });

  function typesOf(events: Array<{ type: string; event?: { type: string; delta?: { type?: string }; content_block?: { type?: string } } }>): string[] {
    return events.map((e) => {
      if (e.type === 'user') return 'user';
      const cb = e.event?.content_block?.type;
      const dt = e.event?.delta?.type;
      return cb ?? dt ?? e.event?.type ?? e.type;
    });
  }

  it('emits message_start + thinking-block + text-block for a PLANNER_RESPONSE with thinking + content', () => {
    const line = JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: 'visible content',
      thinking: 'inner thought',
    });
    const parse = makeAgyLineParser();
    const state = baseState();
    const events = parseJsonl([...parse(line, state)]) as Array<{
      type: string;
      event?: { type: string; delta?: { type?: string }; content_block?: { type?: string } };
    }>;
    expect(state.messageStarted).toBe(true);
    expect(state.emittedAny).toBe(true);
    // textBlockOpened toggles back to false after the block closes
    // within the same step — see emitPlannerResponse in agy-transcript.ts.
    expect(state.textBlockOpened).toBe(false);
    // Order per agy-transcript-MAPPING.md: thinking block first, then
    // text block. Each block has its own start / delta / stop bracket.
    expect(typesOf(events)).toEqual([
      'message_start',
      'thinking',
      'thinking_delta',
      'content_block_stop',
      'text',
      'text_delta',
      'content_block_stop',
    ]);
  });

  it('skips USER_INPUT lines (those carry our own prompt)', () => {
    const line = JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      content: 'whatever',
    });
    const parse = makeAgyLineParser();
    const state = baseState();
    const events = [...parse(line, state)];
    expect(events.length).toBe(0);
    expect(state.messageStarted).toBe(false);
    expect(state.emittedAny).toBe(false);
  });

  it('emits a tool_use content block + result-line pair for a dispatched tool call', () => {
    const parse = makeAgyLineParser();
    const state = baseState();
    const dispatch = parseJsonl([
      ...parse(
        JSON.stringify({
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [{ name: 'list_dir', args: { DirectoryPath: '"/tmp"' } }],
        }),
        state,
      ),
    ]) as Array<{
      type: string;
      event?: { type: string; delta?: { type?: string; partial_json?: string }; content_block?: { type?: string; id?: string; name?: string } };
    }>;
    const result = parseJsonl([
      ...parse(
        JSON.stringify({
          step_index: 3,
          source: 'MODEL',
          type: 'LIST_DIRECTORY',
          status: 'DONE',
          content: 'dir contents…',
        }),
        state,
      ),
    ]) as Array<{
      type: string;
      message?: { content?: Array<{ type?: string; tool_use_id?: string; content?: string }> };
    }>;
    expect(typesOf(dispatch)).toEqual([
      'message_start',
      'tool_use',
      'input_json_delta',
      'content_block_stop',
    ]);
    const toolBlock = dispatch[1]!.event!.content_block!;
    expect(toolBlock.type).toBe('tool_use');
    expect(toolBlock.name).toBe('list_dir');
    expect(toolBlock.id!.startsWith('agy-tc-')).toBe(true);
    expect(dispatch[2]!.event!.delta!.partial_json).toContain('"DirectoryPath"');
    // Result line is a `user` envelope carrying the tool_result block
    // with a matching tool_use_id.
    expect(result.length).toBe(1);
    expect(result[0]!.type).toBe('user');
    const block = result[0]!.message!.content![0]!;
    expect(block.type).toBe('tool_result');
    expect(block.tool_use_id).toBe(toolBlock.id);
    expect(block.content).toBe('dir contents…');
  });

  it('emits a tool result for ERROR-status results too (the user must see failures)', () => {
    const parse = makeAgyLineParser();
    const state = baseState();
    // Dispatch first
    void [
      ...parse(
        JSON.stringify({
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [{ name: 'list_dir', args: {} }],
        }),
        state,
      ),
    ];
    const errResult = parseJsonl([
      ...parse(
        JSON.stringify({
          step_index: 3,
          source: 'MODEL',
          type: 'LIST_DIRECTORY',
          status: 'ERROR',
          content: 'Permission denied',
        }),
        state,
      ),
    ]) as Array<{ type: string; message?: { content?: Array<{ content?: string }> } }>;
    expect(errResult.length).toBe(1);
    expect(errResult[0]!.type).toBe('user');
    expect(errResult[0]!.message!.content![0]!.content).toBe('Permission denied');
  });

  it('silently drops a tool result with no pending dispatch (defensive)', () => {
    const parse = makeAgyLineParser();
    const state = baseState();
    // No PLANNER_RESPONSE-with-tool_calls before this — pendingResults FIFO is empty.
    const events = [...parse(
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'LIST_DIRECTORY',
        status: 'DONE',
        content: 'dangling',
      }),
      state,
    )];
    // Lazy message_start fires (first MODEL line), but no tool_result
    // synthesised — the Emitter would otherwise emit a ToolCallResult
    // with an unknown id.
    expect(events.length).toBe(1);
  });

  it('emits thinking + tool_use blocks (no text block) when PLANNER_RESPONSE has thinking + tool_calls', () => {
    const line = JSON.stringify({
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      thinking: 'planning a tool call',
      tool_calls: [{ name: 'list_dir', args: {} }],
    });
    const parse = makeAgyLineParser();
    const state = baseState();
    const events = parseJsonl([...parse(line, state)]) as Array<{ type: string; event?: { type: string; delta?: { type?: string }; content_block?: { type?: string } } }>;
    expect(typesOf(events)).toEqual([
      'message_start',
      'thinking',
      'thinking_delta',
      'content_block_stop',
      'tool_use',
      'input_json_delta',
      'content_block_stop',
    ]);
    expect(state.textBlockOpened).toBe(false);
  });

  it('emits ONLY tool_use events for a PLANNER_RESPONSE with only tool_calls (no thinking, no content)', () => {
    // VIB-194: tool dispatches alone are now first-class UI surface.
    // The old "emit nothing" behaviour (VIB-193 round-1 #1) was a
    // workaround for the missing tool-call surface — VIB-194 replaces
    // it with the proper surface.
    const line = JSON.stringify({
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'list_dir', args: { Path: '"/tmp"' } }],
    });
    const parse = makeAgyLineParser();
    const state = baseState();
    const events = parseJsonl([...parse(line, state)]) as Array<{ type: string; event?: { type: string; delta?: { type?: string }; content_block?: { type?: string } } }>;
    expect(typesOf(events)).toEqual([
      'message_start',
      'tool_use',
      'input_json_delta',
      'content_block_stop',
    ]);
    expect(state.messageStarted).toBe(true);
    expect(state.emittedAny).toBe(true);
  });

  it('each PLANNER_RESPONSE with visible-content opens its own text block (Emitter collapses on the AG-UI side)', () => {
    const parse = makeAgyLineParser();
    const state = baseState();
    const a = parseJsonl([...parse(JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'first' }), state)]) as Array<{ type: string; event?: { type: string; delta?: { type?: string }; content_block?: { type?: string } } }>;
    const b = parseJsonl([...parse(JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'second' }), state)]) as Array<{ type: string; event?: { type: string; delta?: { type?: string }; content_block?: { type?: string } } }>;
    expect(typesOf(a)).toEqual([
      'message_start',
      'text',
      'text_delta',
      'content_block_stop',
    ]);
    // Second step: NO message_start (already opened); opens its own
    // text content block. The Emitter (agui.ts §6.3) collapses all
    // text deltas under one host id into one continuous text bubble,
    // so the user still sees one assistant message body.
    expect(typesOf(b)).toEqual([
      'text',
      'text_delta',
      'content_block_stop',
    ]);
  });

  it('ignores non-JSON lines without tearing down the stream', () => {
    const parse = makeAgyLineParser();
    const state = baseState();
    // A bare non-JSON line — should produce nothing, but later valid lines still parse.
    expect([...parse('not json at all', state)].length).toBe(0);
    expect(state.messageStarted).toBe(false);
    // Subsequent line parses fine — JSON.parse failure returns silently;
    // the next valid line is still processed.
    const events = [...parse(JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'after-bad' }), state)];
    expect(events.length).toBeGreaterThan(0);
  });

  it('skips PLANNER_RESPONSE with status RUNNING (not terminal — wait for DONE)', () => {
    const line = JSON.stringify({
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'RUNNING',
      thinking: 'mid-thought',
    });
    const parse = makeAgyLineParser();
    const state = baseState();
    // Lazy message_start still fires for the first MODEL line; the
    // PLANNER_RESPONSE-with-RUNNING body is what gets skipped.
    const events = [...parse(line, state)];
    expect(events.length).toBe(1);
    const obj = JSON.parse(new TextDecoder().decode(events[0]!)) as { event: { type: string } };
    expect(obj.event.type).toBe('message_start');
  });
});

describe('transcriptTailSource — discovery', () => {
  let scratch: string;
  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'vib193-ts-'));
  });
  afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });
  beforeEach(() => {
    __resetClaimedDirsForTests();
  });
  afterEach(() => {
    __resetClaimedDirsForTests();
  });

  async function makeStubDirAt(delayMs: number, content: string): Promise<{ dir: string; finished: Promise<void> }> {
    const dir = join(scratch, `turn-${Date.now()}-${Math.random()}`);
    const finished = (async () => {
      await new Promise((r) => setTimeout(r, delayMs));
      await mkdir(join(dir, '.system_generated/logs'), { recursive: true });
      await writeFile(join(dir, '.system_generated/logs/transcript.jsonl'), content, 'utf8');
    })();
    return { dir, finished };
  }

  it('finds a stub dir created ~100ms after spawn', async () => {
    const fixture = await Bun.file(join(import.meta.dir, 'fixtures/agy/fibonacci-thinking.transcript.jsonl')).text();
    const startedAt = Date.now();
    const { finished } = await makeStubDirAt(100, fixture);
    const src = transcriptTailSource({
      brainRoot: scratch,
      startedAt,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: finished.then(() => 0),
      messageId: 'agy-stub',
      discoveryTimeoutMs: 5000,
      pollIntervalMs: 50,
    });
    const chunks = await collect(src.stream);
    const events = parseJsonl(chunks) as Array<{ event?: { type: string; delta?: { type: string } } }>;
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]!.event!.type).toBe('message_start');
    expect(events.some((e) => e.event?.delta?.type === 'thinking_delta')).toBe(true);
    expect(events.some((e) => e.event?.delta?.type === 'text_delta')).toBe(true);
  });

  it('finds a stub dir created ~1000ms after spawn (long startup)', async () => {
    const fixture = await Bun.file(join(import.meta.dir, 'fixtures/agy/fibonacci-thinking.transcript.jsonl')).text();
    const startedAt = Date.now();
    const { finished } = await makeStubDirAt(1000, fixture);
    const src = transcriptTailSource({
      brainRoot: scratch,
      startedAt,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: finished.then(() => 0),
      messageId: 'agy-stub',
      discoveryTimeoutMs: 5000,
      pollIntervalMs: 50,
    });
    const chunks = await collect(src.stream);
    const events = parseJsonl(chunks) as Array<{ event?: { type: string; delta?: { type: string } } }>;
    expect(events.some((e) => e.event?.delta?.type === 'thinking_delta')).toBe(true);
  });

  it('returns empty stream on discovery timeout (graceful degradation)', async () => {
    const startedAt = Date.now();
    const src = transcriptTailSource({
      brainRoot: scratch,
      startedAt,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: new Promise<number>((r) => setTimeout(() => r(0), 350)),
      messageId: 'agy-empty',
      discoveryTimeoutMs: 300,
      pollIntervalMs: 50,
    });
    const chunks = await collect(src.stream);
    expect(chunks.length).toBe(0);
  });

  it('returns empty stream when the brainRoot does not exist (graceful)', async () => {
    const startedAt = Date.now();
    const src = transcriptTailSource({
      brainRoot: join(scratch, 'does-not-exist'),
      startedAt,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: new Promise<number>((r) => setTimeout(() => r(0), 350)),
      messageId: 'agy-empty',
      discoveryTimeoutMs: 200,
      pollIntervalMs: 50,
    });
    const chunks = await collect(src.stream);
    expect(chunks.length).toBe(0);
  });

  it('returns empty stream on isCancelled before dir creation', async () => {
    const startedAt = Date.now();
    let cancelled = false;
    setTimeout(() => {
      cancelled = true;
    }, 100);
    const src = transcriptTailSource({
      brainRoot: scratch,
      startedAt,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: new Promise<number>((r) => setTimeout(() => r(0), 500)),
      messageId: 'agy-cancel',
      isCancelled: () => cancelled,
      discoveryTimeoutMs: 2000,
      pollIntervalMs: 50,
    });
    const chunks = await collect(src.stream);
    expect(chunks.length).toBe(0);
  });

  it('PARALLEL invocations bind to their OWN dirs — verified by onDirDiscovered (round-1 fix)', async () => {
    // Round-1 review finding #2: prior impl allowed adapter B to bind
    // to adapter A's dir whenever B's own dir hadn't appeared yet. The
    // fix (ctime>=startedAt filter + in-process claimed-set) means
    // each adapter MUST end up on a distinct dir.
    const fixture = await Bun.file(join(import.meta.dir, 'fixtures/agy/fibonacci-thinking.transcript.jsonl')).text();

    let dirA: string | null = null;
    let dirB: string | null = null;

    const startedAtA = Date.now();
    const a = await makeStubDirAt(200, fixture);
    const srcA = transcriptTailSource({
      brainRoot: scratch,
      startedAt: startedAtA,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: a.finished.then(() => 0),
      messageId: 'agy-A',
      discoveryTimeoutMs: 3000,
      pollIntervalMs: 50,
      onDirDiscovered: (dir) => {
        dirA = dir;
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    const startedAtB = Date.now();
    const b = await makeStubDirAt(200, fixture);
    const srcB = transcriptTailSource({
      brainRoot: scratch,
      startedAt: startedAtB,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: b.finished.then(() => 0),
      messageId: 'agy-B',
      discoveryTimeoutMs: 3000,
      pollIntervalMs: 50,
      onDirDiscovered: (dir) => {
        dirB = dir;
      },
    });
    const [chunksA, chunksB] = await Promise.all([collect(srcA.stream), collect(srcB.stream)]);
    expect(chunksA.length).toBeGreaterThan(0);
    expect(chunksB.length).toBeGreaterThan(0);
    // Round-1 fix verification: each source bound to a distinct dir.
    expect(dirA).not.toBeNull();
    expect(dirB).not.toBeNull();
    expect(dirA).not.toBe(dirB);
  });

  it('claimed-set prevents adapter B from binding to adapter A’s already-claimed dir (round-1 fix)', async () => {
    // Scenario: adapter A spawns, dir A appears, A claims it. Adapter
    // B spawns 50 ms later; its pre-snapshot does NOT include dirA
    // (created just after B's snapshot races with A's claim). Without
    // the claimed-set, B would see dirA as the only candidate (ctime
    // passes B's startedAt filter — dirA.ctime > B.startedAt) and
    // bind to it. With the claimed-set, B's filter excludes dirA and
    // B's discovery times out cleanly, falling through to the host's
    // fallback path.
    const fixture = await Bun.file(join(import.meta.dir, 'fixtures/agy/fibonacci-thinking.transcript.jsonl')).text();

    let aDir: string | null = null;
    const startedAtA = Date.now();
    const a = await makeStubDirAt(80, fixture);
    const srcA = transcriptTailSource({
      brainRoot: scratch,
      startedAt: startedAtA,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: a.finished.then(() => 0),
      messageId: 'agy-A',
      discoveryTimeoutMs: 2000,
      pollIntervalMs: 50,
      onDirDiscovered: (dir) => {
        aDir = dir;
      },
    });
    // Drain A first so the claimed-set is populated.
    const chunksA = await collect(srcA.stream);
    expect(chunksA.length).toBeGreaterThan(0);
    expect(aDir).not.toBeNull();

    // Now spawn B with no own dir creation. B should not bind to A's
    // dir (claimed-set blocks it) and discover nothing within the
    // timeout, then close empty so the host can fall back.
    let bDir: string | null = null;
    const startedAtB = Date.now();
    const srcB = transcriptTailSource({
      brainRoot: scratch,
      startedAt: startedAtB,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited: new Promise<number>((r) => setTimeout(() => r(0), 400)),
      messageId: 'agy-B',
      discoveryTimeoutMs: 300,
      pollIntervalMs: 50,
      onDirDiscovered: (dir) => {
        bDir = dir;
      },
    });
    const chunksB = await collect(srcB.stream);
    expect(chunksB.length).toBe(0);
    expect(bDir).toBeNull();
  });
});

describe('mergeSources', () => {
  it('forwards all events from a single source unchanged', async () => {
    const a: EventSource = {
      stream: (async function* () {
        yield textDeltaLine('one');
        yield textDeltaLine('two');
      })(),
      async close() {},
    };
    const merged = mergeSources([a]);
    const events = parseJsonl(await collect(merged.stream)) as Array<{ event: { delta: { text: string } } }>;
    expect(events.map((e) => e.event.delta.text)).toEqual(['one', 'two']);
  });

  it('interleaves two sources in race-as-arrives order', async () => {
    const a: EventSource = {
      stream: (async function* () {
        await new Promise((r) => setTimeout(r, 10));
        yield textDeltaLine('A1');
        await new Promise((r) => setTimeout(r, 30));
        yield textDeltaLine('A2');
      })(),
      async close() {},
    };
    const b: EventSource = {
      stream: (async function* () {
        await new Promise((r) => setTimeout(r, 20));
        yield textDeltaLine('B1');
      })(),
      async close() {},
    };
    const merged = mergeSources([a, b]);
    const events = parseJsonl(await collect(merged.stream)) as Array<{ event: { delta: { text: string } } }>;
    // Expected race order: A1 (10ms), B1 (20ms), A2 (40ms).
    expect(events.map((e) => e.event.delta.text)).toEqual(['A1', 'B1', 'A2']);
  });

  it('close() drains both sources', async () => {
    let closedA = false;
    let closedB = false;
    const a: EventSource = { stream: (async function* () {})(), async close() { closedA = true; } };
    const b: EventSource = { stream: (async function* () {})(), async close() { closedB = true; } };
    const merged = mergeSources([a, b]);
    await merged.close();
    expect(closedA).toBe(true);
    expect(closedB).toBe(true);
  });
});

describe('transcriptTailSource — file-tail growth', () => {
  let scratch: string;
  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'vib193-tg-'));
  });
  afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  it('reads lines as the file grows mid-tail (simulates step-by-step writes)', async () => {
    const dirName = `growing-${Date.now()}`;
    const dir = join(scratch, dirName);
    const logsDir = join(dir, '.system_generated/logs');
    let resolveExit: (n: number) => void = () => {};
    const exited = new Promise<number>((r) => {
      resolveExit = r;
    });

    const startedAt = Date.now();
    const src = transcriptTailSource({
      brainRoot: scratch,
      startedAt,
      transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
      parseLine: makeAgyLineParser(),
      exited,
      messageId: 'agy-growing',
      discoveryTimeoutMs: 2000,
      pollIntervalMs: 50,
    });
    const collector = (async () => {
      const out: Uint8Array[] = [];
      for await (const c of src.stream) out.push(c);
      return out;
    })();

    // Step 1: create the dir + first line after 80ms.
    await new Promise((r) => setTimeout(r, 80));
    await mkdir(logsDir, { recursive: true });
    const transcript = join(logsDir, 'transcript.jsonl');
    await writeFile(transcript, JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'q' }) + '\n');
    // Step 2: append first PLANNER_RESPONSE 150ms later.
    await new Promise((r) => setTimeout(r, 150));
    await appendFile(transcript, JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'first thought', content: 'first visible' }) + '\n');
    // Step 3: second response 150ms later.
    await new Promise((r) => setTimeout(r, 150));
    await appendFile(transcript, JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'second visible' }) + '\n');
    // Step 4: process exits.
    await new Promise((r) => setTimeout(r, 100));
    resolveExit(0);

    const chunks = await collector;
    const events = parseJsonl(chunks) as Array<{ event?: { type: string; delta?: { type: string; text?: string; thinking?: string } } }>;
    // Order: message_start, thinking_delta(first), content_block_start, text_delta(first), text_delta(second), content_block_stop, message_stop
    const types = events.map((e) => e.event!.type);
    expect(types[0]).toBe('message_start');
    // At least one thinking delta and two text deltas.
    expect(events.filter((e) => e.event?.delta?.type === 'thinking_delta').length).toBeGreaterThanOrEqual(1);
    expect(events.filter((e) => e.event?.delta?.type === 'text_delta').length).toBeGreaterThanOrEqual(2);
    // Terminal close-out.
    expect(events.some((e) => e.event?.type === 'content_block_stop')).toBe(true);
    expect(events.some((e) => e.event?.type === 'message_stop')).toBe(true);
  });
});

// Suppress unused-import warnings — these symbols are part of the public
// surface tested above by name.
void messageStopLine;
void blockStopLine;
void textBlockStartLine;
void resultSuccessLine;
void messageStartLine;
