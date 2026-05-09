// Defensive stream-json parser for `claude --output-format=stream-json`.
// Only the fields the v0.1 backend actually consumes are typed; everything
// else is preserved on the raw object for the JSONL log.

export const MAX_LINE_BYTES = 16 * 1024 * 1024;

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'text_delta'; text: string }
  | { type: 'thinking'; thinking: string }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: unknown;
    }
  | {
      type: 'tool_result';
      tool_use_id: string;
      content: unknown;
    }
  | { type: string; [k: string]: unknown };

export type ParsedLine =
  | {
      type: 'system';
      subtype?: string;
      session_id?: string;
      [k: string]: unknown;
    }
  | {
      type: 'assistant';
      message?: { content?: ContentBlock[]; [k: string]: unknown };
      [k: string]: unknown;
    }
  | {
      type: 'user';
      message?: { content?: ContentBlock[]; [k: string]: unknown };
      [k: string]: unknown;
    }
  | {
      type: 'stream_event';
      event?: { type?: string; [k: string]: unknown };
      [k: string]: unknown;
    }
  | {
      type: 'result';
      subtype?: string;
      result?: string;
      is_error?: boolean;
      [k: string]: unknown;
    }
  | {
      type: 'rate_limit_event';
      [k: string]: unknown;
    }
  | { type: string; [k: string]: unknown };

export type LineParseResult =
  | { kind: 'valid'; line: ParsedLine; raw: string }
  | { kind: 'invalid'; reason: 'syntax' | 'oversize'; raw: string };

const UTF8 = new TextEncoder();

function utf8Length(s: string): number {
  return UTF8.encode(s).byteLength;
}

export function parseLine(raw: string): LineParseResult {
  if (raw.length === 0 || raw.trim() === '') {
    return { kind: 'invalid', reason: 'syntax', raw };
  }
  if (utf8Length(raw) > MAX_LINE_BYTES) {
    return { kind: 'invalid', reason: 'oversize', raw };
  }
  try {
    const obj = JSON.parse(raw) as unknown;
    if (
      obj === null ||
      typeof obj !== 'object' ||
      typeof (obj as { type?: unknown }).type !== 'string'
    ) {
      return { kind: 'invalid', reason: 'syntax', raw };
    }
    return { kind: 'valid', line: obj as ParsedLine, raw };
  } catch {
    return { kind: 'invalid', reason: 'syntax', raw };
  }
}

// Accumulates byte chunks, splits on `\n`, holds a trailing partial line for
// the next push. Decodes incrementally so multi-byte UTF-8 sequences spanning
// chunk boundaries are not mangled. Tracks the byte length of the in-progress
// line and trips the 16MB cap *before* a newline is seen so a malformed CLI
// emitting an unbounded line cannot exhaust memory; recovery happens at the
// next newline (or at EOF, via `flush()`).
export class LineBuffer {
  private decoder = new TextDecoder('utf-8');
  // Decoded text accumulated for the current (in-progress) line.
  private pending = '';
  // UTF-8 byte count for the current line so far. Tracked separately
  // because `pending.length` is UTF-16 code units, not bytes.
  private pendingBytes = 0;
  // Once tripped, we drop further bytes for the current line and wait for
  // a newline (or EOF); then we emit ONE oversize entry and resume.
  private tripped = false;

  push(chunk: Uint8Array): LineParseResult[] {
    const out: LineParseResult[] = [];
    let pos = 0;
    while (pos < chunk.byteLength) {
      const remaining = chunk.subarray(pos);
      const nlIdx = remaining.indexOf(0x0a);

      if (this.tripped) {
        if (nlIdx === -1) {
          // No newline yet — drop the rest of the chunk.
          return out;
        }
        // Newline closes the oversize line. Emit one verdict and resume.
        out.push({ kind: 'invalid', reason: 'oversize', raw: '' });
        this.tripped = false;
        this.dropCurrentLine();
        pos += nlIdx + 1;
        continue;
      }

      if (nlIdx === -1) {
        // No newline in the remaining bytes — charge them all to the
        // current line; trip if that pushes us over the cap.
        if (this.pendingBytes + remaining.byteLength > MAX_LINE_BYTES) {
          this.tripped = true;
          this.dropCurrentLine();
          return out;
        }
        this.pending += this.decoder.decode(remaining, { stream: true });
        this.pendingBytes += remaining.byteLength;
        return out;
      }

      // Newline present — `nlIdx` bytes belong to the current line;
      // the byte at `nlIdx` is `\n`; the rest starts a new line.
      if (this.pendingBytes + nlIdx > MAX_LINE_BYTES) {
        // Oversize line that does end with `\n` in this chunk.
        out.push({ kind: 'invalid', reason: 'oversize', raw: '' });
        this.dropCurrentLine();
        pos += nlIdx + 1;
        continue;
      }
      // Decode the segment up to (not including) the newline. `\n` (0x0a)
      // is always a complete codepoint by itself, so the pre-newline byte
      // run is guaranteed to end at a codepoint boundary; `decoder.decode`
      // with `stream: true` will yield the full text.
      const seg = remaining.subarray(0, nlIdx);
      this.pending += this.decoder.decode(seg, { stream: true });
      const raw = this.pending;
      this.pending = '';
      this.pendingBytes = 0;
      if (raw.length > 0) out.push(parseLine(raw));
      pos += nlIdx + 1;
    }
    return out;
  }

  // Force any remaining buffered bytes to be decoded. Emits a final line if
  // the last record was not newline-terminated, OR a deferred `oversize`
  // verdict if a tripped line never saw a closing newline.
  flush(): LineParseResult[] {
    const out: LineParseResult[] = [];
    if (this.tripped) {
      out.push({ kind: 'invalid', reason: 'oversize', raw: '' });
      this.tripped = false;
      this.dropCurrentLine();
      return out;
    }
    this.pending += this.decoder.decode();
    if (this.pending.length > 0) {
      out.push(parseLine(this.pending));
      this.pending = '';
      this.pendingBytes = 0;
    }
    return out;
  }

  // Reset all state for the in-progress line, INCLUDING the TextDecoder.
  // `decoder.decode(seg, { stream: true })` retains an unfinished multi-byte
  // codepoint internally; if the line is dropped (oversize), those leftover
  // bytes would otherwise contaminate the next decoded line. Replace the
  // decoder so the next line starts from a clean state.
  private dropCurrentLine(): void {
    this.pending = '';
    this.pendingBytes = 0;
    this.decoder = new TextDecoder('utf-8');
  }
}
