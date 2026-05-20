// VIB-191 / VIB-193 — Antigravity CLI (`agy`) executor adapter.
//
// VIB-191 landed a plain-text synth: buffer agy --print stdout, then emit
// a single chunked partial-mode stream-json trace. That works but emits
// no thinking tokens and no per-step content streaming — agy hides those
// behind its own internal logging.
//
// VIB-193 layers a transcript-tail path on top:
//
// 1. Spawn `.holicode/scripts/agy-exec.sh --prompt <text>` and remember
//    the spawn moment + pre-snapshot of `~/.gemini/antigravity-cli/brain/`.
// 2. PREFERRED PATH — `transcriptTailSource` discovers the new brain dir
//    once agy creates it (~2.2 s after spawn per live probe), then tails
//    `<dir>/.system_generated/logs/transcript.jsonl`. Each
//    `PLANNER_RESPONSE` line yields `thinking_delta` + `text_delta`
//    stream-json events at step granularity. This is the live-thinking
//    surface VIB-191 review identified as missing.
// 3. FALLBACK PATH — if discovery times out (no brain dir within 8 s),
//    or the transcript file never appears, or the parser sniffs an
//    incompatible JSONL shape, the adapter falls through to VIB-191's
//    original plain-text synth: buffer stdout, chunk it into text_delta
//    events. The turn still completes — graceful degradation, never
//    break a turn.
// 4. Yields the synthetic trace through the same `SpawnHandle` shape as
//    `spawnClaude`, so the route layer + `Emitter` consume it unchanged.
// 5. Suppresses terminal `result` lines on adapter-initiated cancel
//    (VIB-191 round-1 review finding #1) for BOTH the tail path and the
//    fallback path.
//
// PoC scope per VIB-193 — what we still DO NOT do:
//   - True per-token streaming (transcript is step-level). See
//     NOTE(vib-193-followup-1).
//   - `inotify` discovery — polling at 150 ms is the PoC default.
//     See NOTE(vib-193-followup-2).
//   - Multi-turn `--continue` resume — discovery looks for a NEW dir.
//     See NOTE(vib-193-followup-4).
//   - Tool-call surfacing. See NOTE(vib-193-followup-5).

import type { Subprocess } from 'bun';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { env } from './env.ts';
import type { SpawnHandle, SpawnOpts } from './spawn.ts';
import {
  blockStopLine,
  chunkText,
  jsonl,
  MAX_DELTA_CHARS,
  messageStartLine,
  messageStopLine,
  resultErrorLine,
  resultSuccessLine,
  textBlockStartLine,
  textDeltaLine,
  transcriptTailSource,
  type EventSource,
  type ParseState,
} from './event-sources.ts';
import {
  AGY_TRANSCRIPT_REL_PATH,
  defaultAgyBrainRoot,
  makeAgyLineParser,
} from './agy-transcript.ts';

const KILL_GRACE_MS = 2000;
const STDERR_TAIL_BYTES = 8 * 1024;

// `MAX_DELTA_CHARS` is re-exported through `event-sources.ts`; consumers
// of this module that still reference the old export keep working.
export { MAX_DELTA_CHARS };

// Resolve the wrapper relative to the repo root. `import.meta.dir` here
// is `<repo>/experiments/agent-shell/server`; three levels up gets the
// repo root.
function defaultWrapperPath(): string {
  return resolve(import.meta.dir, '..', '..', '..', '.holicode/scripts/agy-exec.sh');
}

export function spawnAgy(opts: SpawnOpts): SpawnHandle {
  const wrapper = env.agyWrapper ?? defaultWrapperPath();
  const args = ['--prompt', opts.prompt];
  if (opts.cwd) args.push('--cwd', opts.cwd);
  // VIB-191 — `opts.sessionId` is the HoliChat session UUID, NOT an agy
  // conversation id. We do NOT pass it as --conversation; mapping is a
  // follow-up. (Doing it naively would attempt to resume a non-existent
  // agy conversation on every turn and error out.)
  const argv: readonly string[] = Object.freeze([wrapper, ...args]);

  console.log(`[agent-shell] spawning agy wrapper: ${argv.join(' ')}`);

  // Capture the spawn moment + pre-snapshot BEFORE Bun.spawn so the
  // transcript-tail source has the tightest possible discovery window.
  // (A small jitter is fine — the new dir's ctime will still be after
  // startedAt by the CLI's startup cost.)
  const startedAt = Date.now();
  const brainRoot = env.agyBrainDir ?? defaultAgyBrainRoot();

  const proc = Bun.spawn([wrapper, ...args], {
    cwd: opts.cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  // agy --print reads no stdin in our usage; close it immediately.
  void (async () => {
    try {
      await proc.stdin.end();
    } catch {
      /* already closed */
    }
  })();

  const stderrTail = startStderrDrain(proc.stderr as ReadableStream<Uint8Array>);

  // Buffer stdout regardless of which path wins. The tail-path doesn't
  // use stdout content (only the JSONL), but the fallback path needs it,
  // and we must drain stdout anyway or the process will block on a full
  // pipe.
  const stdoutBuffered = bufferStream(proc.stdout as ReadableStream<Uint8Array>);

  let killed = false;
  const exited = (async () => {
    const code = await proc.exited;
    return { code, signal: null };
  })();

  const messageId = `agy-${randomUUID()}`;

  return {
    stdout: synthesiseStream({
      brainRoot,
      startedAt,
      messageId,
      exited: proc.exited,
      stdoutText: () => stdoutBuffered.text(),
      stderrTail: () => stderrTail.read(),
      isCancelled: () => killed,
    }),
    exited,
    proc,
    argv,
    stderrTail: () => stderrTail.read(),
    async cancel() {
      if (killed) return;
      killed = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        /* gone */
      }
      const t = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* gone */
        }
      }, KILL_GRACE_MS);
      try {
        await proc.exited;
      } finally {
        clearTimeout(t);
      }
    },
    dispose() {
      // No additional resources beyond what Bun handles.
    },
  };
}

/** PoC stream synthesis: try the transcript-tail path first, fall back
 *  to plain-text synth if the tail emits nothing or yields no events. */
export async function* synthesiseStream(input: {
  brainRoot: string;
  startedAt: number;
  messageId: string;
  exited: Promise<number>;
  stdoutText: () => Promise<string>;
  stderrTail: () => string;
  isCancelled?: () => boolean;
}): AsyncIterable<Uint8Array> {
  const enc = new TextEncoder();
  const state: ParseState = {
    messageId: input.messageId,
    messageStarted: false,
    textBlockOpened: false,
    emittedAny: false,
  };

  // ── Try the transcript-tail path ──────────────────────────────────
  // Round-1 review fix: pass our own `state` into the source so we can
  // observe `state.emittedAny` after the stream closes. Without this,
  // the tail mutates its own internal state and we double-emit via the
  // fallback branch on every successful transcript-tail turn.
  const tail: EventSource = transcriptTailSource({
    brainRoot: input.brainRoot,
    startedAt: input.startedAt,
    transcriptRelPath: AGY_TRANSCRIPT_REL_PATH,
    parseLine: makeAgyLineParser(),
    exited: input.exited,
    isCancelled: input.isCancelled,
    messageId: input.messageId,
    state,
    discoveryTimeoutMs: env.agyDiscoveryTimeoutMs,
    onDirDiscovered: (dir) => {
      console.log(`[agent-shell] agy transcript dir discovered: ${dir}`);
    },
  });

  for await (const chunk of tail.stream) {
    if (input.isCancelled?.()) return;
    yield chunk;
  }

  const exitCode = await input.exited;

  if (input.isCancelled?.()) return;

  if (state.emittedAny) {
    // Transcript path delivered. Close blocks (if not already closed by
    // the source's terminal logic) and emit success.
    if (state.textBlockOpened) {
      yield blockStopLine(0);
      state.textBlockOpened = false;
    }
    if (state.messageStarted) {
      yield messageStopLine();
      state.messageStarted = false;
    }
    if (exitCode === 0) {
      yield resultSuccessLine();
    } else {
      const tailText = input.stderrTail() || `agy exited ${exitCode}`;
      yield resultErrorLine(tailText);
    }
    return;
  }

  // ── Fallback: plain-text synth from buffered stdout ───────────────
  // No transcript content reached us. Could be: agy auth lapsed, agy
  // exited too early to write, the JSONL schema changed, or discovery
  // timed out. Either way: VIB-191's original chunked synth still
  // works against the buffered stdout — never break a turn.
  //
  // NOTE(vib-193-followup-8): the silently-empty agy case (auth lapsed,
  // exit 0, no output) currently degrades to an empty turn here. We
  // could detect "transcript path failed AND stdout is empty AND exit
  // 0" and surface a deliberate error instead of an empty success.
  const text = await input.stdoutText();
  console.log(
    `[agent-shell] agy transcript path produced no events — falling back to plain-text synth (${text.length} chars stdout)`,
  );

  if (exitCode === 0) {
    yield messageStartLine(input.messageId);
    yield textBlockStartLine(0);
    if (text.length === 0) {
      // Keep the synth shape uniform — emit one empty delta so the host
      // opens + closes cleanly. The reducer skips empty `delta` strings.
      yield enc.encode(
        JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: '' },
          },
        }) + '\n',
      );
    } else {
      for (const slice of chunkText(text)) {
        yield textDeltaLine(slice);
      }
    }
    yield blockStopLine(0);
    yield messageStopLine();
    yield resultSuccessLine();
    return;
  }

  // Non-zero exit (and no transcript content) — surface a result/error.
  const tailText = input.stderrTail() || `agy exited ${exitCode}`;
  yield resultErrorLine(tailText);
}

interface StderrTail {
  read(): string;
}

function startStderrDrain(stream: ReadableStream<Uint8Array>): StderrTail {
  let ring = new Uint8Array(0);
  void (async () => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        if (value.byteLength >= STDERR_TAIL_BYTES) {
          ring = value.subarray(value.byteLength - STDERR_TAIL_BYTES).slice();
        } else {
          const merged = new Uint8Array(ring.byteLength + value.byteLength);
          merged.set(ring, 0);
          merged.set(value, ring.byteLength);
          ring =
            merged.byteLength <= STDERR_TAIL_BYTES
              ? merged
              : merged.subarray(merged.byteLength - STDERR_TAIL_BYTES).slice();
        }
      }
    } catch {
      /* swallow */
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already released */
      }
    }
  })();
  return {
    read(): string {
      return new TextDecoder('utf-8', { fatal: false }).decode(ring);
    },
  };
}

/** Drain a `ReadableStream<Uint8Array>` to completion in the background,
 *  exposing the accumulated text on demand. The fallback path needs the
 *  full stdout buffer; the tail path doesn't read it but still needs the
 *  pipe drained or the child blocks. */
function bufferStream(stream: ReadableStream<Uint8Array>): { text: () => Promise<string> } {
  const drain = (async (): Promise<string> => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = stream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already released */
      }
    }
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(merged);
  })();
  return { text: () => drain };
}

// VIB-191 backwards-compat — the original `synthesiseAguiStream` shape
// was exported and is used by tests. Keep it as a thin wrapper around
// the new pipeline so the test suite (and any downstream caller) keeps
// working without changes. The signature is unchanged.
//
// VIB-193: routing change — when called with a ReadableStream, we
// buffer it and feed through the plain-text fallback half of
// `synthesiseStream` (no transcript dir is searched, since the caller
// is the test which mocks the stdout). This preserves the VIB-191
// review-fix shape (chunked + cancel-suppressed) without the new
// discovery layer.
export async function* synthesiseAguiStream(input: {
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  stderrTail: () => string;
  isCancelled?: () => boolean;
}): AsyncIterable<Uint8Array> {
  // Drain stdout to a string. agy --print is non-streaming — the full
  // response lands at process exit.
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = input.stdout.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(merged);
  const exitCode = await input.exited;

  if (input.isCancelled?.()) return;

  const msgId = `agy-${randomUUID()}`;
  const enc = new TextEncoder();

  if (exitCode === 0) {
    yield messageStartLine(msgId);
    yield textBlockStartLine(0);
    if (text.length === 0) {
      yield enc.encode(
        JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: '' },
          },
        }) + '\n',
      );
    } else {
      for (const slice of chunkText(text)) {
        yield textDeltaLine(slice);
      }
    }
    yield blockStopLine(0);
    yield messageStopLine();
    yield resultSuccessLine();
    return;
  }

  const stderrTail = input.stderrTail() || `agy exited ${exitCode}`;
  yield jsonl({
    type: 'result',
    subtype: 'error',
    result: stderrTail.slice(0, 2048),
    is_error: true,
  });
}

// Reference unused suppressors so this module is not flagged when
// future expansion adds typed-only references.
export type _UnusedSubprocessReference = Subprocess;
