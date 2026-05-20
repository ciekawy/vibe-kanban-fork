// VIB-191 / VIB-193 / VIB-194 — Antigravity CLI (`agy`) executor adapter
// unit tests.
//
// Scope: pure functions (parseModelList, synthesiseAguiStream,
// synthesiseStream) + the listAgyModels fallback path via a stub
// wrapper script + the VIB-193 transcript-tail wiring against a stub
// brain dir + the VIB-194 full-event-mapping regression against real
// agy 1.0.0 transcripts. The real `agy` binary is NOT exercised here;
// that's covered by the manual smoke test (deferred behind auth gate
// — see spike-eventsource-abstraction.md §2.3 and the live-smoke notes
// at the bottom of `agy-transcript-MAPPING.md`).

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AGY_FALLBACK_MODELS,
  listAgyModels,
  parseModelList,
} from '../server/executor-models.ts';
import { synthesiseAguiStream, synthesiseStream } from '../server/spawn-agy.ts';
import { AGY_TRANSCRIPT_REL_PATH } from '../server/agy-transcript.ts';
import { __resetClaimedDirsForTests } from '../server/event-sources.ts';

afterEach(() => {
  delete process.env.AGY_WRAPPER;
  delete process.env.AGENT_SHELL_AGY_DISCOVERY_TIMEOUT_MS;
  __resetClaimedDirsForTests();
});

function writeStub(script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'agy-stub-'));
  const path = join(dir, 'agy-stub.sh');
  writeFileSync(path, script, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

describe('parseModelList', () => {
  it('parses newline-delimited plain text', () => {
    expect(parseModelList('gemini-3.5-flash\ngemini-3.5-pro\n')).toEqual([
      'gemini-3.5-flash',
      'gemini-3.5-pro',
    ]);
  });

  it('returns [] for empty / whitespace-only input', () => {
    expect(parseModelList('')).toEqual([]);
    expect(parseModelList('   \n  \n')).toEqual([]);
  });

  it('skips comment lines starting with #', () => {
    expect(
      parseModelList('# header\ngemini-3.5-flash\n# trailing comment\n'),
    ).toEqual(['gemini-3.5-flash']);
  });

  it('parses a JSON array of strings', () => {
    expect(parseModelList('["a","b","c"]')).toEqual(['a', 'b', 'c']);
  });

  it('parses a JSON array of {id} objects', () => {
    expect(parseModelList('[{"id":"a"},{"id":"b"}]')).toEqual(['a', 'b']);
  });

  it('parses a JSON {models:[...]} envelope', () => {
    expect(
      parseModelList('{"models":[{"id":"a"},{"id":"b"}]}'),
    ).toEqual(['a', 'b']);
  });

  it('falls back to plain-list parsing on invalid JSON', () => {
    expect(parseModelList('[not json\ngemini-x')).toEqual([
      '[not json',
      'gemini-x',
    ]);
  });
});

describe('listAgyModels — runtime probe + fallback', () => {
  it('returns probed models (source=probe) when the wrapper prints a non-empty list', async () => {
    const stub = writeStub(
      `#!/usr/bin/env bash\nset -e\nif [[ "$1" == "--list-models" ]]; then\n  echo "model-a"\n  echo "model-b"\n  exit 0\nfi\nexit 99\n`,
    );
    process.env.AGY_WRAPPER = stub;
    const out = await listAgyModels();
    expect(out).toEqual([
      { id: 'model-a', source: 'probe' },
      { id: 'model-b', source: 'probe' },
    ]);
  });

  it('returns hardcoded fallback (source=fallback) when the wrapper exits non-zero', async () => {
    const stub = writeStub(
      `#!/usr/bin/env bash\necho "boom" >&2\nexit 1\n`,
    );
    process.env.AGY_WRAPPER = stub;
    const out = await listAgyModels();
    expect(out).toEqual(
      AGY_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' as const })),
    );
  });

  it('returns hardcoded fallback when the wrapper prints empty output', async () => {
    const stub = writeStub(`#!/usr/bin/env bash\nexit 0\n`);
    process.env.AGY_WRAPPER = stub;
    const out = await listAgyModels();
    expect(out).toEqual(
      AGY_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' as const })),
    );
  });

  it('returns fallback when the wrapper path is missing', async () => {
    process.env.AGY_WRAPPER = '/nonexistent/agy-wrapper-stub.sh';
    const out = await listAgyModels();
    expect(out).toEqual(
      AGY_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' as const })),
    );
  });

  // VIB-191 round-1 review finding #3 regression: the SHIPPED wrapper
  // (`.holicode/scripts/agy-exec.sh`) MUST exit non-zero on its
  // `--list-models` fallback path so the backend tags entries as
  // `source: 'fallback'`. The earlier round-1 code printed the fallback
  // list AND exit 0, which made `listAgyModels()` mislabel them as
  // `source: 'probe'`.
  it('real wrapper: --list-models on agy 1.0.0 falls back with source:fallback', async () => {
    // Resolve the actual repo wrapper, not a stub.
    delete process.env.AGY_WRAPPER;
    const out = await listAgyModels();
    expect(out.length).toBeGreaterThan(0);
    for (const m of out) {
      expect(m.source).toBe('fallback');
    }
    // Implementation detail held by `executor-models.ts:AGY_FALLBACK_MODELS`;
    // we don't pin the exact list here so a future addition doesn't break
    // the regression. The provenance tag is what matters.
  });
});

describe('synthesiseAguiStream', () => {
  function stdoutOf(text: string): ReadableStream<Uint8Array> {
    const enc = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        if (text.length > 0) controller.enqueue(enc.encode(text));
        controller.close();
      },
    });
  }

  async function collectLines(
    stream: AsyncIterable<Uint8Array>,
  ): Promise<string[]> {
    let out = '';
    const dec = new TextDecoder();
    for await (const chunk of stream) {
      out += dec.decode(chunk, { stream: true });
    }
    out += dec.decode();
    return out.split('\n').filter((l) => l.length > 0);
  }

  it('emits chunked stream_event + result/success on a 0-exit', async () => {
    const lines = await collectLines(
      synthesiseAguiStream({
        stdout: stdoutOf('hello world\n'),
        exited: Promise.resolve(0),
        stderrTail: () => '',
      }),
    );
    // Expected shape: message_start, content_block_start, content_block_delta,
    // content_block_stop, message_stop, result/success → 6 lines.
    expect(lines.length).toBe(6);
    const ms = JSON.parse(lines[0]!) as {
      type: string;
      event: { type: string; message: { id: string } };
    };
    expect(ms.type).toBe('stream_event');
    expect(ms.event.type).toBe('message_start');
    expect(ms.event.message.id.startsWith('agy-')).toBe(true);
    const cbs = JSON.parse(lines[1]!) as {
      event: { type: string; index: number; content_block: { type: string } };
    };
    expect(cbs.event.type).toBe('content_block_start');
    expect(cbs.event.index).toBe(0);
    expect(cbs.event.content_block.type).toBe('text');
    const delta = JSON.parse(lines[2]!) as {
      event: { type: string; delta: { type: string; text: string } };
    };
    expect(delta.event.type).toBe('content_block_delta');
    expect(delta.event.delta.type).toBe('text_delta');
    expect(delta.event.delta.text).toBe('hello world\n');
    expect((JSON.parse(lines[3]!) as { event: { type: string } }).event.type).toBe(
      'content_block_stop',
    );
    expect((JSON.parse(lines[4]!) as { event: { type: string } }).event.type).toBe(
      'message_stop',
    );
    const result = JSON.parse(lines[5]!) as { type: string; subtype: string };
    expect(result.type).toBe('result');
    expect(result.subtype).toBe('success');
  });

  // VIB-191 round-1 review finding #2 regression: a single response that
  // would have blown the 16 MiB MAX_LINE_BYTES cap if emitted as one
  // assistant line MUST be split into multiple text_delta records, each
  // well under the cap.
  it('chunks a >16 MiB response into multiple text_delta lines under the parser cap', async () => {
    // 24 MiB of ASCII 'A' — single-line assistant emission would JSON-encode
    // to ~24 MiB on its own (`"text":"AAAA...AAA"` plus envelope), well past
    // the 16 MiB parser cap. Chunked emission keeps each line ~1 MiB.
    const big = 'A'.repeat(24 * 1024 * 1024);
    const PARSER_MAX_LINE_BYTES = 16 * 1024 * 1024;
    const lines = await collectLines(
      synthesiseAguiStream({
        stdout: stdoutOf(big),
        exited: Promise.resolve(0),
        stderrTail: () => '',
      }),
    );
    const enc = new TextEncoder();
    // No single line may exceed the parser cap.
    for (const l of lines) {
      expect(enc.encode(l).byteLength).toBeLessThan(PARSER_MAX_LINE_BYTES);
    }
    // Exactly 24 text_delta chunks (24 MiB / 1 MiB) — plus message_start,
    // content_block_start, content_block_stop, message_stop, result.
    const deltas = lines.filter((l) => l.includes('"content_block_delta"'));
    expect(deltas.length).toBe(24);
    // Concatenating the deltas reconstructs the original.
    const reconstructed = deltas
      .map((l) => JSON.parse(l) as { event: { delta: { text: string } } })
      .map((p) => p.event.delta.text)
      .join('');
    expect(reconstructed.length).toBe(big.length);
  });

  it('emits an empty text_delta when stdout is empty (uniform shape)', async () => {
    const lines = await collectLines(
      synthesiseAguiStream({
        stdout: stdoutOf(''),
        exited: Promise.resolve(0),
        stderrTail: () => '',
      }),
    );
    expect(lines.length).toBe(6);
    const delta = JSON.parse(lines[2]!) as {
      event: { delta: { text: string } };
    };
    expect(delta.event.delta.text).toBe('');
  });

  it('emits a result/error line on a non-zero exit', async () => {
    const lines = await collectLines(
      synthesiseAguiStream({
        stdout: stdoutOf(''),
        exited: Promise.resolve(2),
        stderrTail: () => 'auth failed',
      }),
    );
    expect(lines.length).toBe(1);
    const result = JSON.parse(lines[0]!) as {
      type: string;
      subtype: string;
      is_error: boolean;
      result: string;
    };
    expect(result.type).toBe('result');
    expect(result.subtype).toBe('error');
    expect(result.is_error).toBe(true);
    expect(result.result).toContain('auth failed');
  });

  it('uses a synthetic stderr tail when none was captured', async () => {
    const lines = await collectLines(
      synthesiseAguiStream({
        stdout: stdoutOf(''),
        exited: Promise.resolve(127),
        stderrTail: () => '',
      }),
    );
    const result = JSON.parse(lines[0]!) as { result: string };
    expect(result.result).toContain('agy exited 127');
  });

  // VIB-191 round-1 review finding #1 regression: cancel-initiated kills
  // must NOT yield any terminal line. The route's `emitter.cancel()` is
  // responsible for the SSE-side `RunFinished{cancelled}`; a synthetic
  // `result/error` afterwards would cause `handleLine` to log a spurious
  // `session_failed` to the JSONL trace.
  it('yields nothing terminal when isCancelled() is true (suppresses result/error on adapter-initiated cancel)', async () => {
    const lines = await collectLines(
      synthesiseAguiStream({
        stdout: stdoutOf('partial response before kill'),
        // SIGTERM via Bun.spawn returns code 143; non-zero exit normally
        // triggers the error branch — but isCancelled() takes precedence.
        exited: Promise.resolve(143),
        stderrTail: () => 'agy was killed mid-print',
        isCancelled: () => true,
      }),
    );
    expect(lines.length).toBe(0);
  });

  it('still emits the chunked sequence on a 0-exit when isCancelled() is false', async () => {
    const lines = await collectLines(
      synthesiseAguiStream({
        stdout: stdoutOf('ok'),
        exited: Promise.resolve(0),
        stderrTail: () => '',
        isCancelled: () => false,
      }),
    );
    expect(lines.length).toBe(6);
  });
});

// ──────────────────────────────────────────────────────────────────────
// VIB-193 — `synthesiseStream` (the new pipeline that prefers the
// transcript-tail path and falls through to plain-text synth).

describe('VIB-193 synthesiseStream — transcript-tail happy path', () => {
  async function collectLines(stream: AsyncIterable<Uint8Array>): Promise<string[]> {
    let out = '';
    const dec = new TextDecoder();
    for await (const chunk of stream) out += dec.decode(chunk, { stream: true });
    out += dec.decode();
    return out.split('\n').filter((l) => l.length > 0);
  }

  it('emits message_start, thinking_delta, content_block_start, text_delta, ..., result/success when the transcript path delivers', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'vib193-syn-'));
    try {
      const startedAt = Date.now();
      const fixture = await Bun.file(
        join(import.meta.dir, 'fixtures/agy/fibonacci-thinking.transcript.jsonl'),
      ).text();

      // Lazy-create the brain dir 100ms after spawn (simulates real CLI
      // startup race).
      const writerDone = (async () => {
        await new Promise((r) => setTimeout(r, 100));
        const dir = join(scratch, 'turn-uuid');
        await mkdir(join(dir, '.system_generated/logs'), { recursive: true });
        await writeFile(join(dir, AGY_TRANSCRIPT_REL_PATH), fixture, 'utf8');
      })();
      const exited = writerDone.then(() => 0);

      const lines = await collectLines(
        synthesiseStream({
          brainRoot: scratch,
          startedAt,
          messageId: 'agy-fixture',
          exited,
          stdoutText: async () => '',
          stderrTail: () => '',
          isCancelled: () => false,
        }),
      );

      const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
      // Shape: message_start → thinking_delta → content_block_start → text_delta → content_block_stop → message_stop → result/success.
      expect(events.length).toBeGreaterThanOrEqual(7);
      const types = events.map((e) => {
        if (e.type === 'result') return `result/${(e as { subtype?: string }).subtype}`;
        return ((e as { event?: { type?: string; delta?: { type?: string } } }).event?.delta?.type ??
          (e as { event?: { type?: string } }).event?.type) as string;
      });
      expect(types[0]).toBe('message_start');
      expect(types).toContain('thinking_delta');
      expect(types).toContain('content_block_start');
      expect(types).toContain('text_delta');
      expect(types).toContain('content_block_stop');
      expect(types).toContain('message_stop');
      expect(types[types.length - 1]).toBe('result/success');
      // Round-1 fix verification: when the transcript path delivered,
      // synthesiseStream MUST NOT also emit the fallback message.
      // Exactly one assistant message must appear on the wire — the
      // tighter assertion catches the shared-state bug surfaced by
      // CODEX review round 1.
      const messageStarts = types.filter((t) => t === 'message_start').length;
      const messageStops = types.filter((t) => t === 'message_stop').length;
      expect(messageStarts).toBe(1);
      expect(messageStops).toBe(1);
      // And no spurious empty-text_delta from the fallback branch:
      const emptyTextDeltas = events.filter(
        (e) =>
          (e as { event?: { delta?: { type?: string; text?: string } } }).event?.delta?.type === 'text_delta' &&
          (e as { event: { delta: { text: string } } }).event.delta.text === '',
      ).length;
      expect(emptyTextDeltas).toBe(0);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('falls back to plain-text synth when the transcript path produces no events (empty brain dir)', async () => {
    process.env.AGENT_SHELL_AGY_DISCOVERY_TIMEOUT_MS = '200';
    const scratch = await mkdtemp(join(tmpdir(), 'vib193-syn-empty-'));
    try {
      const startedAt = Date.now();
      const lines = await collectLines(
        synthesiseStream({
          brainRoot: scratch,
          startedAt,
          messageId: 'agy-fallback',
          exited: Promise.resolve(0),
          stdoutText: async () => 'fallback content from buffered stdout',
          stderrTail: () => '',
          isCancelled: () => false,
        }),
      );
      const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
      // Fallback emits message_start → content_block_start → text_delta(fallback content) → content_block_stop → message_stop → result/success
      const types = events.map((e) => {
        if (e.type === 'result') return `result/${(e as { subtype?: string }).subtype}`;
        return ((e as { event?: { type?: string; delta?: { type?: string } } }).event?.delta?.type ??
          (e as { event?: { type?: string } }).event?.type) as string;
      });
      expect(types[0]).toBe('message_start');
      expect(types).toContain('text_delta');
      expect(types[types.length - 1]).toBe('result/success');
      // The text_delta should contain the fallback stdout.
      const td = events.find(
        (e) => (e as { event?: { delta?: { type?: string } } }).event?.delta?.type === 'text_delta',
      ) as { event: { delta: { text: string } } };
      expect(td.event.delta.text).toBe('fallback content from buffered stdout');
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('suppresses all output on isCancelled in the transcript-tail path', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'vib193-syn-cancel-'));
    try {
      const startedAt = Date.now();
      const lines = await collectLines(
        synthesiseStream({
          brainRoot: scratch,
          startedAt,
          messageId: 'agy-cancelled',
          exited: Promise.resolve(143),
          stdoutText: async () => 'should not surface',
          stderrTail: () => 'killed',
          isCancelled: () => true,
        }),
      );
      expect(lines.length).toBe(0);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('on non-zero exit + no transcript content, emits a result/error from stderrTail', async () => {
    process.env.AGENT_SHELL_AGY_DISCOVERY_TIMEOUT_MS = '200';
    const scratch = await mkdtemp(join(tmpdir(), 'vib193-syn-err-'));
    try {
      const startedAt = Date.now();
      const lines = await collectLines(
        synthesiseStream({
          brainRoot: scratch,
          startedAt,
          messageId: 'agy-err',
          exited: Promise.resolve(2),
          stdoutText: async () => '',
          stderrTail: () => 'auth failed',
          isCancelled: () => false,
        }),
      );
      const last = JSON.parse(lines[lines.length - 1]!) as {
        type: string;
        subtype: string;
        is_error?: boolean;
        result?: string;
      };
      expect(last.type).toBe('result');
      expect(last.subtype).toBe('error');
      expect(last.is_error).toBe(true);
      expect(last.result).toContain('auth failed');
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});

// ──────────────────────────────────────────────────────────────────────
// VIB-194 — full event mapping regression. Two real agy 1.0.0
// transcripts captured 2026-05-20 (worker validation) — kept verbatim
// under `test/fixtures/agy/real-*.transcript.jsonl`. These cover the
// two regression scenarios called out in the VIB-194 issue body:
//
//   - `real-rich-thinking`  (79 events, 37 tool calls, 12 thinking)
//   - `real-zero-thinking`  (33 events, 15 tool calls, 0 thinking)
//
// We synth the transcript through `synthesiseStream` and assert on the
// downstream JSONL shape — that is, that the parser produces the
// Claude-equivalent stream-json events (`tool_use` content blocks +
// `input_json_delta` + `tool_result` user lines + thinking_delta +
// text_delta) the existing Emitter turns into AG-UI events.

describe('VIB-194 full event mapping — real agy transcript regression', () => {
  async function collectLines(stream: AsyncIterable<Uint8Array>): Promise<string[]> {
    let out = '';
    const dec = new TextDecoder();
    for await (const chunk of stream) out += dec.decode(chunk, { stream: true });
    out += dec.decode();
    return out.split('\n').filter((l) => l.length > 0);
  }

  async function runFixture(fixtureName: string): Promise<{
    lines: string[];
    events: Array<Record<string, unknown>>;
  }> {
    const scratch = await mkdtemp(join(tmpdir(), 'vib194-real-'));
    const startedAt = Date.now();
    const fixture = await Bun.file(
      join(import.meta.dir, 'fixtures/agy', fixtureName),
    ).text();
    const writerDone = (async () => {
      await new Promise((r) => setTimeout(r, 50));
      const dir = join(scratch, 'turn-uuid');
      await mkdir(join(dir, '.system_generated/logs'), { recursive: true });
      await writeFile(join(dir, AGY_TRANSCRIPT_REL_PATH), fixture, 'utf8');
    })();
    const exited = writerDone.then(() => 0);
    try {
      const lines = await collectLines(
        synthesiseStream({
          brainRoot: scratch,
          startedAt,
          messageId: 'agy-real',
          exited,
          stdoutText: async () => '',
          stderrTail: () => '',
          isCancelled: () => false,
        }),
      );
      const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
      return { lines, events };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  function contentBlockType(ev: Record<string, unknown>): string | undefined {
    const e = ev.event as { content_block?: { type?: unknown } } | undefined;
    return typeof e?.content_block?.type === 'string' ? e.content_block.type : undefined;
  }
  function deltaType(ev: Record<string, unknown>): string | undefined {
    const e = ev.event as { delta?: { type?: unknown } } | undefined;
    return typeof e?.delta?.type === 'string' ? e.delta.type : undefined;
  }
  function eventType(ev: Record<string, unknown>): string | undefined {
    const e = ev.event as { type?: unknown } | undefined;
    return typeof e?.type === 'string' ? e.type : undefined;
  }

  it('real-rich-thinking (f592e6e3): 37 tool calls + 12 thinking blocks + final text', async () => {
    const { events } = await runFixture('real-rich-thinking.transcript.jsonl');

    // Exactly one host message bracket pair.
    const messageStarts = events.filter((e) => eventType(e) === 'message_start').length;
    const messageStops = events.filter((e) => eventType(e) === 'message_stop').length;
    expect(messageStarts).toBe(1);
    expect(messageStops).toBe(1);

    // Exactly one `result/success` terminator at the end.
    const last = events[events.length - 1]!;
    expect(last.type).toBe('result');
    expect((last as { subtype: string }).subtype).toBe('success');

    // 37 tool_use content blocks (one per dispatched call).
    const toolStarts = events.filter((e) => contentBlockType(e) === 'tool_use');
    expect(toolStarts.length).toBe(37);
    // Each carries a stable id + name.
    for (const ev of toolStarts) {
      const cb = (ev.event as { content_block: { id: string; name: string } }).content_block;
      expect(cb.id.startsWith('agy-tc-')).toBe(true);
      expect(cb.name.length).toBeGreaterThan(0);
    }
    // Each tool dispatch carries an `input_json_delta` with the args.
    const inputJsonDeltas = events.filter((e) => deltaType(e) === 'input_json_delta');
    expect(inputJsonDeltas.length).toBe(37);

    // 37 tool_result `user` lines — one per dispatch.
    const toolResults = events.filter((e) => e.type === 'user');
    expect(toolResults.length).toBe(37);
    for (const ev of toolResults) {
      const blocks = (
        (ev as { message: { content: Array<Record<string, unknown>> } }).message.content
      );
      expect(blocks[0]!.type).toBe('tool_result');
      expect(typeof blocks[0]!.tool_use_id).toBe('string');
      expect((blocks[0]!.tool_use_id as string).startsWith('agy-tc-')).toBe(true);
    }

    // 12 thinking blocks (the spike's exact non-empty-thinking count
    // for this turn).
    const thinkingStarts = events.filter((e) => contentBlockType(e) === 'thinking');
    expect(thinkingStarts.length).toBe(12);
    // At least 12 thinking_delta events (one per chunkText slice;
    // each thinking text is well under MAX_DELTA_CHARS so exactly 12).
    const thinkingDeltas = events.filter((e) => deltaType(e) === 'thinking_delta');
    expect(thinkingDeltas.length).toBeGreaterThanOrEqual(12);

    // Text blocks: at least one for the final assistant message, plus
    // any interleaved PLANNER_RESPONSE-with-content steps. This
    // transcript has one intermediate text step (step 7) plus the
    // final text step (step 79) = 2 text blocks. The Emitter
    // collapses both into one continuous text bubble per the reducer
    // contract (agui.ts §6.3) so the user still sees one assistant
    // message body.
    const textStarts = events.filter((e) => contentBlockType(e) === 'text');
    expect(textStarts.length).toBe(2);
    const textDeltas = events.filter((e) => deltaType(e) === 'text_delta');
    expect(textDeltas.length).toBeGreaterThanOrEqual(2);
  });

  it('real-zero-thinking (643def8a): 15 tool calls + final text, NO thinking, UI never blank', async () => {
    const { events } = await runFixture('real-zero-thinking.transcript.jsonl');

    // One host bracket pair, one success result.
    const messageStarts = events.filter((e) => eventType(e) === 'message_start').length;
    const messageStops = events.filter((e) => eventType(e) === 'message_stop').length;
    expect(messageStarts).toBe(1);
    expect(messageStops).toBe(1);

    // 15 tool dispatches.
    const toolStarts = events.filter((e) => contentBlockType(e) === 'tool_use');
    expect(toolStarts.length).toBe(15);
    const toolResults = events.filter((e) => e.type === 'user');
    expect(toolResults.length).toBe(15);

    // ZERO thinking events — this is the regression: a real agy turn
    // can have NO thinking and the UI still needs to show tool-call
    // progression rather than a blank spinner. We assert that
    // content_block_start{tool_use} appears BEFORE message_stop —
    // i.e. the UI gets tool cards as the turn runs.
    const thinkingStarts = events.filter((e) => contentBlockType(e) === 'thinking');
    expect(thinkingStarts.length).toBe(0);
    const thinkingDeltas = events.filter((e) => deltaType(e) === 'thinking_delta');
    expect(thinkingDeltas.length).toBe(0);

    // First user-visible event after message_start is the first tool
    // dispatch — proves the UI gets progress immediately, not at
    // end-of-turn.
    const messageStartIdx = events.findIndex((e) => eventType(e) === 'message_start');
    const firstToolIdx = events.findIndex((e) => contentBlockType(e) === 'tool_use');
    expect(firstToolIdx).toBeGreaterThan(messageStartIdx);
    expect(firstToolIdx).toBeLessThan(messageStartIdx + 3); // immediately after the lazy open

    // Final text block.
    const textStarts = events.filter((e) => contentBlockType(e) === 'text');
    expect(textStarts.length).toBe(1);
  });

  it('caps oversized tool_result content to MAX_TOOL_RESULT_CHARS', async () => {
    // Construct a tiny transcript: 1 dispatch + 1 huge result.
    const scratch = await mkdtemp(join(tmpdir(), 'vib194-cap-'));
    try {
      const huge = 'A'.repeat(512 * 1024); // 512 KiB > 256 KiB cap
      const transcript = [
        JSON.stringify({
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          status: 'DONE',
          content: 'go',
        }),
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [{ name: 'run_command', args: { Command: '"yes"' } }],
        }),
        JSON.stringify({
          step_index: 2,
          source: 'MODEL',
          type: 'RUN_COMMAND',
          status: 'DONE',
          content: huge,
        }),
        JSON.stringify({
          step_index: 3,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'done',
        }),
        '',
      ].join('\n');

      const startedAt = Date.now();
      const writerDone = (async () => {
        await new Promise((r) => setTimeout(r, 50));
        const dir = join(scratch, 'turn-uuid');
        await mkdir(join(dir, '.system_generated/logs'), { recursive: true });
        await writeFile(join(dir, AGY_TRANSCRIPT_REL_PATH), transcript, 'utf8');
      })();
      const exited = writerDone.then(() => 0);

      const lines = await collectLines(
        synthesiseStream({
          brainRoot: scratch,
          startedAt,
          messageId: 'agy-cap',
          exited,
          stdoutText: async () => '',
          stderrTail: () => '',
          isCancelled: () => false,
        }),
      );
      const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
      const toolResults = events.filter((e) => e.type === 'user');
      expect(toolResults.length).toBe(1);
      const content = (
        toolResults[0] as {
          message: { content: Array<{ content: string }> };
        }
      ).message.content[0]!.content;
      expect(content.length).toBeLessThan(huge.length);
      expect(content.endsWith('[…truncated]')).toBe(true);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
