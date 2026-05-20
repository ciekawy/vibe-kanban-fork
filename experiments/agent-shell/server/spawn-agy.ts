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
// 2. Synthesises a tiny stream-json trace from that text:
//      { "type": "assistant",
//        "message": { "id": "agy-<uuid>",
//                     "content": [{ "type": "text", "text": "<out>" }] } }
//      { "type": "result", "subtype": "success", "result": "<out>" }
//    on success, or:
//      { "type": "result", "subtype": "error", "result": "<stderr-tail>",
//        "is_error": true }
//    on non-zero exit.
// 3. Yields that synthetic trace through the same `SpawnHandle` shape as
//    `spawnClaude`, so the route layer and `Emitter` (whole-message mode,
//    per `agui.ts` § Whole-message mode) consume it unchanged.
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
    // The async iterator buffers all stdout, then emits the synthetic
    // stream-json trace as a single chunk once agy exits. This is the
    // simplest correct implementation for non-streaming output; revisit
    // if agy adds true streaming.
    stdout: synthesiseAguiStream({
      stdout: proc.stdout as ReadableStream<Uint8Array>,
      exited: proc.exited.then((c) => c),
      stderrTail: () => stderrTail.read(),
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
}): AsyncIterable<Uint8Array> {
  // Drain stdout to a string. agy --print outputs the model response
  // verbatim, then exits. Average response sizes in the PoC are small
  // (hundreds of bytes to a few KB); a single allocation is fine.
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

  const enc = new TextEncoder();
  const msgId = `agy-${randomUUID()}`;

  if (exitCode === 0) {
    const assistantLine = JSON.stringify({
      type: 'assistant',
      message: {
        id: msgId,
        content: [{ type: 'text', text }],
      },
    }) + '\n';
    const resultLine = JSON.stringify({
      type: 'result',
      subtype: 'success',
      result: text,
    }) + '\n';
    yield enc.encode(assistantLine + resultLine);
    return;
  }

  // Non-zero exit → surface as a result/error line. The route layer's
  // `handleLine` flags this as `isError` and the turn ends in `failed`
  // status with a `RunError` event downstream (via `emitter.fail`).
  const stderrTail = input.stderrTail() || `agy exited ${exitCode}`;
  const errLine = JSON.stringify({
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
