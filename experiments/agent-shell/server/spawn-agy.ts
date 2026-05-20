// VIB-191 — Antigravity CLI (`agy`) executor adapter.
//
// agy 1.0.0 emits plain-text output from `--print`, NOT stream-json. To keep
// the downstream `parser.ts`/`agui.ts` pipeline executor-agnostic, this
// adapter:
//
// 1. Spawns `.holicode/scripts/agy-exec.sh --prompt <text>` and collects
//    its full stdout to completion (no live streaming — agy's print mode
//    buffers internally). Time-to-first-byte: ~3-5s; time-to-completion
//    depends on response length.
// 2. Synthesises a chunked stream-json trace (partial-message mode, the
//    same shape `agui.ts:handleStreamEvent` parses for the live Claude path)
//    from that text:
//      { type:"stream_event", event:{ type:"message_start",
//                                     message:{ id:"agy-<uuid>" } } }
//      { type:"stream_event", event:{ type:"content_block_start",
//                                     index:0, content_block:{ type:"text" } } }
//      { type:"stream_event", event:{ type:"content_block_delta",
//                                     index:0,
//                                     delta:{ type:"text_delta",
//                                             text:"<chunk-1>" } } }
//      ... (one per `MAX_DELTA_CHARS` slice) ...
//      { type:"stream_event", event:{ type:"content_block_stop", index:0 } }
//      { type:"stream_event", event:{ type:"message_stop" } }
//      { type:"result", subtype:"success" }
//    on success, or:
//      { type:"result", subtype:"error", result:"<stderr-tail>",
//        is_error:true }
//    on non-zero exit (when the cancel did NOT originate from this adapter).
//    Chunking exists to honor `parser.ts:MAX_LINE_BYTES = 16 MiB`; a single
//    monolithic assistant line for a long response would deterministically
//    be flagged `line_oversize` (VIB-191 round-1 review finding #2).
// 3. Yields that synthetic trace through the same `SpawnHandle` shape as
//    `spawnClaude`, so the route layer and `Emitter` consume it unchanged.
//    Partial-mode (stream_event) was chosen over whole-message mode because
//    the latter requires the entire text inside one JSON line; partial-mode
//    naturally chunks the text into independent JSONL records.
// 4. Suppresses the terminal `result` line on adapter-initiated cancel
//    (VIB-191 round-1 review finding #1). Without this, the route's
//    `handleLine` writes a spurious `session_failed` to the JSONL log on
//    every cancelled agy turn (`routes.ts:handleLine` treats any
//    `is_error:true` result line as a failure), making cancelled turns
//    indistinguishable from real failures in forensic traces.
//
// What we explicitly DO NOT do here (PoC scope per VIB-191):
//   - No live streaming. agy --print is non-streaming; future agy releases
//     may add JSON output or SSE; revisit then.
//   - No thinking blocks. agy 1.0.0 has no equivalent surface.
//   - No tool-call observability. agy auto-approves with
//     `--dangerously-skip-permissions` in interactive mode; print mode
//     doesn't expose tool calls today.
//   - No conversation resume. We don't pass `--conversation` yet; first
//     follow-up will add it once we wire session-id mapping. The wrapper
//     already accepts the flag.

import type { Subprocess } from 'bun';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { env } from './env.ts';
import type { SpawnHandle, SpawnOpts } from './spawn.ts';

const KILL_GRACE_MS = 2000;
const STDERR_TAIL_BYTES = 8 * 1024;

// Maximum characters of agy text per synthesised `text_delta` event. Picked
// conservatively well below `parser.ts:MAX_LINE_BYTES` (16 MiB) so that the
// JSON-escaped envelope around a chunk (worst case ~6x for `\uXXXX`-heavy
// payloads) still fits comfortably on one line. 1 MiB chars ≈ 2-4 MiB UTF-8
// in the worst case + JSON overhead → ~5 MiB per line, half the cap.
const MAX_DELTA_CHARS = 1 * 1024 * 1024;

// Resolve the wrapper relative to the repo root. The agent-shell experiment
// lives at `<repo>/experiments/agent-shell/`; `.holicode/scripts/` is at
// the repo root. `import.meta.dir` here is `<repo>/experiments/agent-shell/server`,
// so three levels up gets us to `<repo>`.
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

  const proc = Bun.spawn([wrapper, ...args], {
    cwd: opts.cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  // agy --print reads no stdin in our usage; close it immediately so the
  // child never waits on it.
  void (async () => {
    try {
      await proc.stdin.end();
    } catch {
      /* already closed */
    }
  })();

  const stderrTail = startStderrDrain(proc.stderr as ReadableStream<Uint8Array>);

  let killed = false;
  const exited = (async () => {
    const code = await proc.exited;
    return { code, signal: null };
  })();

  return {
    // The async iterator buffers all stdout, then emits a chunked synthetic
    // stream-json trace once agy exits. Chunking honors
    // `parser.ts:MAX_LINE_BYTES`; suppression-on-cancel honors the round-1
    // review's `session_failed` cleanliness contract.
    stdout: synthesiseAguiStream({
      stdout: proc.stdout as ReadableStream<Uint8Array>,
      exited: proc.exited.then((c) => c),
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

// Exported for unit testing — pure synthesis from a stdout/exit pair.
export async function* synthesiseAguiStream(input: {
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  stderrTail: () => string;
  // VIB-191 round-1 review finding #1: when the adapter's own `cancel()`
  // initiated the process termination, the synth must suppress the
  // terminal `result` line — otherwise `routes.ts:handleLine` appends a
  // spurious `session_failed` for a cancelled turn (the SSE/UI side is
  // already finalised by `emitter.cancel()` before the kill, but the
  // route's per-line JSONL append still fires for a late synthetic line).
  // `isCancelled()` is captured at the same boundary as the `killed` flag
  // in `spawnAgy()`, so both halves of the contract stay in sync.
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

  // Cancel suppression: nothing terminal goes on the wire. The route's
  // `emitter.cancel()` has already emitted `RunFinished{cancelled}`; we
  // don't want a `result/error` synth line to land afterwards and write a
  // misleading `session_failed` to the JSONL trace.
  if (input.isCancelled?.()) return;

  const enc = new TextEncoder();
  const msgId = `agy-${randomUUID()}`;

  if (exitCode === 0) {
    // Partial-message-mode synthesis: bracket the response in stream_event
    // lines and chunk the text into `text_delta` events ≤ `MAX_DELTA_CHARS`
    // characters each. `agui.ts:handleStreamEvent` parses this shape into
    // `TextMessageStart` + `TextMessageContent` deltas + `TextMessageEnd`,
    // ending in `RunFinished{success}` on the trailing `result` line.
    yield enc.encode(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_start', message: { id: msgId } },
      }) + '\n',
    );
    yield enc.encode(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      }) + '\n',
    );
    if (text.length === 0) {
      // Empty response: still emit one zero-byte delta so the host opens
      // and closes consistently. Reducer ignores empty `delta` strings
      // (agui.ts:228-235 skips empties), so this is a no-op for the UI
      // but keeps the synth shape uniform — easier to test.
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
      for (let i = 0; i < text.length; i += MAX_DELTA_CHARS) {
        const chunk = text.slice(i, i + MAX_DELTA_CHARS);
        yield enc.encode(
          JSON.stringify({
            type: 'stream_event',
            event: {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: chunk },
            },
          }) + '\n',
        );
      }
    }
    yield enc.encode(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_stop', index: 0 },
      }) + '\n',
    );
    yield enc.encode(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'message_stop' },
      }) + '\n',
    );
    // Terminal `result` line — note we deliberately omit the (potentially
    // huge) `result` text body. `handleLine` only reads `subtype` and
    // `is_error` on this line; the assistant text is already on the wire
    // via the delta chunks above. Including the full text here would
    // re-introduce the 16 MiB line cap risk this whole rework addresses.
    yield enc.encode(
      JSON.stringify({ type: 'result', subtype: 'success' }) + '\n',
    );
    return;
  }

  // Non-zero exit (not adapter-initiated) → surface as a result/error line.
  // The route layer's `handleLine` flags this as `isError` and the turn
  // ends in `failed` status with a `RunError` event downstream (via
  // `emitter.fail`). stderr is bounded to STDERR_TAIL_BYTES (8 KiB) so this
  // line is always well under the parser cap.
  const stderrTail = input.stderrTail() || `agy exited ${exitCode}`;
  const errLine =
    JSON.stringify({
      type: 'result',
      subtype: 'error',
      result: stderrTail.slice(0, 2048),
      is_error: true,
    }) + '\n';
  yield enc.encode(errLine);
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

// Reference unused suppressors so this module is not flagged when
// future expansion adds typed-only references.
export type _UnusedSubprocessReference = Subprocess;
