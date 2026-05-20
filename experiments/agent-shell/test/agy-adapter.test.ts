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

  async function collect(stream: AsyncIterable<Uint8Array>): Promise<string> {
    let out = '';
    const dec = new TextDecoder();
    for await (const chunk of stream) {
      out += dec.decode(chunk, { stream: true });
    }
    return out + dec.decode();
  }

  it('emits assistant + result lines on a 0-exit', async () => {
    const text = await collect(
      synthesiseAguiStream({
        stdout: stdoutOf('hello world\n'),
        exited: Promise.resolve(0),
        stderrTail: () => '',
      }),
    );
    const lines = text.split('\n').filter((l) => l.length > 0);
    expect(lines.length).toBe(2);
    const assistant = JSON.parse(lines[0]!) as {
      type: string;
      message: { id: string; content: Array<{ type: string; text: string }> };
    };
    expect(assistant.type).toBe('assistant');
    expect(assistant.message.id.startsWith('agy-')).toBe(true);
    expect(assistant.message.content[0]?.type).toBe('text');
    expect(assistant.message.content[0]?.text).toBe('hello world\n');
    const result = JSON.parse(lines[1]!) as {
      type: string;
      subtype: string;
      result: string;
    };
    expect(result.type).toBe('result');
    expect(result.subtype).toBe('success');
    expect(result.result).toBe('hello world\n');
  });

  it('emits a result/error line on a non-zero exit', async () => {
    const text = await collect(
      synthesiseAguiStream({
        stdout: stdoutOf(''),
        exited: Promise.resolve(2),
        stderrTail: () => 'auth failed',
      }),
    );
    const lines = text.split('\n').filter((l) => l.length > 0);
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
    const text = await collect(
      synthesiseAguiStream({
        stdout: stdoutOf(''),
        exited: Promise.resolve(127),
        stderrTail: () => '',
      }),
    );
    const lines = text.split('\n').filter((l) => l.length > 0);
    const result = JSON.parse(lines[0]!) as { result: string };
    expect(result.result).toContain('agy exited 127');
  });
});
