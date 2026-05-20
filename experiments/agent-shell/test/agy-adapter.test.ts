// VIB-191 — Antigravity CLI (`agy`) executor adapter unit tests.
//
// Scope: pure functions (parseModelList, synthesiseAguiStream) + the
// listAgyModels fallback path via a stub wrapper script. The real `agy`
// binary is NOT exercised here; that's covered by the manual smoke test
// documented in the spike doc.

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AGY_FALLBACK_MODELS,
  listAgyModels,
  parseModelList,
} from '../server/executor-models.ts';
import { synthesiseAguiStream } from '../server/spawn-agy.ts';

afterEach(() => {
  delete process.env.AGY_WRAPPER;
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
