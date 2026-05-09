import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import {
  LineBuffer,
  MAX_LINE_BYTES,
  parseLine,
} from '../server/parser.ts';

const FIXTURE = join(import.meta.dir, 'fixtures/simple-greeting.jsonl');

describe('parser', () => {
  it('parses the simple-greeting fixture line-by-line and ignores unknown fields', async () => {
    const bytes = new Uint8Array(await Bun.file(FIXTURE).arrayBuffer());
    const buf = new LineBuffer();
    // Feed 7 bytes at a time to exercise chunk boundaries.
    const valid: string[] = [];
    let invalid = 0;
    for (let i = 0; i < bytes.byteLength; i += 7) {
      for (const r of buf.push(bytes.subarray(i, i + 7))) {
        if (r.kind === 'valid') valid.push(r.line.type);
        else invalid += 1;
      }
    }
    for (const r of buf.flush()) {
      if (r.kind === 'valid') valid.push(r.line.type);
      else invalid += 1;
    }
    expect(invalid).toBe(0);
    expect(valid).toEqual([
      'system',
      'stream_event',
      'stream_event',
      'stream_event',
      'stream_event',
      'assistant',
      'stream_event',
      'result',
    ]);
  });

  it('classifies non-JSON lines as invalid syntax without throwing', () => {
    const r = parseLine('this is not json');
    expect(r.kind).toBe('invalid');
    if (r.kind === 'invalid') expect(r.reason).toBe('syntax');
  });

  it('rejects JSON without a string `type` field', () => {
    const r = parseLine('{"foo":"bar"}');
    expect(r.kind).toBe('invalid');
  });

  it('preserves unknown fields on the parsed object (defensive parsing)', () => {
    const r = parseLine(
      '{"type":"system","subtype":"init","extra":42,"nested":{"x":1}}',
    );
    expect(r.kind).toBe('valid');
    if (r.kind === 'valid') {
      const line = r.line as Record<string, unknown>;
      expect(line.type).toBe('system');
      expect(line.extra).toBe(42);
      expect((line.nested as { x: number }).x).toBe(1);
    }
  });

  it('handles partial line buffering across chunks', () => {
    const buf = new LineBuffer();
    const enc = new TextEncoder();
    const a = buf.push(enc.encode('{"type":"system",'));
    const b = buf.push(enc.encode('"subtype":"init"}\n'));
    expect(a).toEqual([]);
    expect(b.length).toBe(1);
    expect(b[0]?.kind).toBe('valid');
  });

  it('trips the byte-cap before a newline arrives and recovers on next \\n', () => {
    // Use a small synthetic cap by stuffing > 16MB of bytes without a
    // newline. We intentionally *don't* allocate 16MB+ in test memory; we
    // rely on the buffer's running byte counter and feed many smaller
    // chunks. To keep the test fast, we synthesize a single oversize chunk
    // of size MAX_LINE_BYTES + 1 (16 MB + 1 byte) of "a"s, then a newline.
    const buf = new LineBuffer();
    const big = new Uint8Array(MAX_LINE_BYTES + 1).fill(0x61); // 'a'
    const out1 = buf.push(big);
    expect(out1.length).toBe(0); // no newline yet → tripped, drop
    const out2 = buf.push(new TextEncoder().encode('\n{"type":"system"}\n'));
    // First entry: the oversize verdict for the dropped line.
    expect(out2[0]?.kind).toBe('invalid');
    if (out2[0]?.kind === 'invalid') expect(out2[0].reason).toBe('oversize');
    // Second entry: the recovered, valid line that follows.
    expect(out2[1]?.kind).toBe('valid');
  });

  it('flags invalid lines (and the run) when JSON has no string `type`', () => {
    const r = parseLine('{"foo":"bar"}');
    expect(r.kind).toBe('invalid');
    if (r.kind === 'invalid') expect(r.reason).toBe('syntax');
  });

  it('does NOT charge a trailing newline against the previous line', () => {
    // A line of MAX_LINE_BYTES bytes followed by `\n` in a separate chunk
    // must NOT be flagged oversize (the cap is on line content, not the
    // line-plus-terminator).
    const buf = new LineBuffer();
    const big = new Uint8Array(MAX_LINE_BYTES).fill(0x61); // 'a'
    const out1 = buf.push(big);
    expect(out1.length).toBe(0);
    const out2 = buf.push(new TextEncoder().encode('\n'));
    expect(out2.length).toBe(1);
    // The 'aaa...' content does not parse as JSON, so it lands as invalid
    // syntax — but the important check here is that the verdict is NOT
    // oversize.
    expect(out2[0]?.kind).toBe('invalid');
    if (out2[0]?.kind === 'invalid') expect(out2[0].reason).toBe('syntax');
  });

  it('does NOT charge next-line bytes against the previous line', () => {
    // Cap line + `\n` + start-of-next-line all in one chunk. The cap line
    // should report invalid-syntax (not oversize); next-line bytes carry
    // forward to the next push.
    const buf = new LineBuffer();
    const enc = new TextEncoder();
    const filler = new Uint8Array(MAX_LINE_BYTES).fill(0x61);
    const tail = enc.encode('\n{"type":"system"}');
    // Concatenate filler + tail into one chunk.
    const chunk = new Uint8Array(filler.byteLength + tail.byteLength);
    chunk.set(filler, 0);
    chunk.set(tail, filler.byteLength);
    const out1 = buf.push(chunk);
    expect(out1.length).toBe(1);
    expect(out1[0]?.kind).toBe('invalid');
    if (out1[0]?.kind === 'invalid') expect(out1[0].reason).toBe('syntax');
    // Now close the next line.
    const out2 = buf.push(enc.encode('\n'));
    expect(out2.length).toBe(1);
    expect(out2[0]?.kind).toBe('valid');
  });

  it('flush() emits a deferred oversize verdict if the tripped line never sees a newline', () => {
    const buf = new LineBuffer();
    const big = new Uint8Array(MAX_LINE_BYTES + 1).fill(0x61);
    expect(buf.push(big).length).toBe(0); // tripped, dropped
    const out = buf.flush();
    expect(out.length).toBe(1);
    expect(out[0]?.kind).toBe('invalid');
    if (out[0]?.kind === 'invalid') expect(out[0].reason).toBe('oversize');
  });

  it('does NOT leak partial multibyte bytes from a dropped oversize line into the next line', () => {
    // Construct a chunk whose final two bytes are the start of the 3-byte
    // UTF-8 sequence for €  (0xE2 0x82 0xAC). The TextDecoder, called with
    // `stream: true`, will buffer those two bytes internally pending the
    // third. Then push another chunk that pushes the line over the cap
    // (without ever finishing the codepoint), tripping the oversize path.
    // After recovery, the next valid line must decode cleanly — without
    // the orphaned 0xE2 0x82 leaking from the dropped decoder state.
    const buf = new LineBuffer();
    const enc = new TextEncoder();
    const chunk1 = new Uint8Array(MAX_LINE_BYTES);
    chunk1.fill(0x61); // 'a'
    chunk1[MAX_LINE_BYTES - 2] = 0xe2;
    chunk1[MAX_LINE_BYTES - 1] = 0x82;
    expect(buf.push(chunk1).length).toBe(0);
    // One more byte pushes us over the cap → trip.
    expect(buf.push(new Uint8Array([0x61])).length).toBe(0);
    // Newline + a fresh, valid JSON line.
    const out = buf.push(enc.encode('\n{"type":"system"}\n'));
    expect(out.length).toBe(2);
    expect(out[0]?.kind).toBe('invalid');
    expect(out[1]?.kind).toBe('valid');
    if (out[1]?.kind === 'valid') {
      // Critical assertion: line.type is exactly "system" — no replacement
      // characters or stray bytes prepended from the dropped line's
      // decoder buffer.
      expect(out[1].line.type).toBe('system');
      expect(out[1].raw).toBe('{"type":"system"}');
    }
  });
});
