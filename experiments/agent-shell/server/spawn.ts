import type { Subprocess } from 'bun';
import { env } from './env.ts';

export interface SpawnOpts {
  cwd: string;
  prompt: string;
  sessionId?: string;
  model?: string;
}

export interface SpawnHandle {
  // Async iterator over decoded stdout chunks (Uint8Array). Consumers feed
  // these into a LineBuffer.
  stdout: AsyncIterable<Uint8Array>;
  // Promise that resolves once the subprocess (or fixture replay) has
  // finished. `code` is the OS exit code; for the fixture replay it is `0`
  // unless replay throws.
  exited: Promise<{ code: number; signal?: NodeJS.Signals | null }>;
  // Send SIGTERM, then SIGKILL after `KILL_GRACE_MS` if still alive.
  cancel(): Promise<void>;
  // The underlying Bun subprocess if a real spawn happened; `undefined` for
  // fixture mode.
  proc?: Subprocess;
  // Cleanup any stderr listeners / read tasks. Idempotent.
  dispose(): void;
  // Last `STDERR_TAIL_BYTES` of stderr, decoded as UTF-8 (with replacement
  // for invalid sequences). Used by `routes.ts` to build a `RunError`
  // payload when the CLI exits non-zero without emitting a `result` line.
  // Returns `''` for the fixture path (no stderr produced).
  stderrTail(): string;
}

const KILL_GRACE_MS = 2000;
// Cap retained stderr at 8 KB. Enough to surface a typical claude error
// banner ("Error: invalid API key", a Node stack trace, etc.) without
// blowing up the heap when a runaway CLI floods stderr.
const STDERR_TAIL_BYTES = 8 * 1024;

export function spawnClaude(opts: SpawnOpts): SpawnHandle {
  if (env.mockFixture) {
    return spawnFromFixture(env.mockFixture);
  }
  return spawnRealClaude(opts);
}

function spawnRealClaude(opts: SpawnOpts): SpawnHandle {
  const args = [
    '--print',
    '--verbose',
    '--output-format=stream-json',
    '--input-format=stream-json',
    '--include-partial-messages',
    '--dangerously-skip-permissions',
  ];
  const model = opts.model ?? env.claudeModel;
  if (model) args.push('--model', model);
  if (opts.sessionId) args.push('--session-id', opts.sessionId);

  // stderr is piped so the route layer can surface the tail in a
  // `RunError` payload on non-zero exit (STORY-02 Scenario 5). The pipe
  // is drained in the background — if it stayed unread, a chatty CLI
  // could fill the kernel buffer and deadlock the child waiting on
  // stdout. The reader retains only the last `STDERR_TAIL_BYTES`.
  const proc = Bun.spawn([env.claudeBin, ...args], {
    cwd: opts.cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const stderrTail = startStderrDrain(
    proc.stderr as ReadableStream<Uint8Array>,
  );

  // v0.1: write the user turn as a single stream-json `user` message line and
  // close stdin so the CLI emits its result and exits.
  const userLine =
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text: opts.prompt }],
      },
    }) + '\n';
  void (async () => {
    try {
      proc.stdin.write(userLine);
      await proc.stdin.end();
    } catch {
      // stdin may already be closed if the proc exited early; ignore.
    }
  })();

  let killed = false;
  const exited = (async () => {
    const code = await proc.exited;
    return { code, signal: null };
  })();

  return {
    stdout: streamReader(proc.stdout as ReadableStream<Uint8Array>),
    exited,
    proc,
    stderrTail: () => stderrTail.read(),
    async cancel() {
      if (killed) return;
      killed = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        /* already gone */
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
      // Bun cleans up on exit; nothing extra to release here.
    },
  };
}

function spawnFromFixture(path: string): SpawnHandle {
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const buf = await Bun.file(path).arrayBuffer();
        controller.enqueue(new Uint8Array(buf));
      } catch (err) {
        controller.error(err);
        return;
      }
      controller.close();
    },
  });
  return {
    stdout: streamReader(stream),
    exited: Promise.resolve({ code: 0, signal: null }),
    stderrTail: () => '',
    async cancel() {
      // Replay can't be cancelled; it ends with the controller.close().
    },
    dispose() {},
  };
}

interface StderrTail {
  read(): string;
}

// Drains stderr into a fixed-size byte ring so the kernel pipe never blocks
// the child on backpressure, and a `read()` call returns the most recent
// `STDERR_TAIL_BYTES` (UTF-8 decoded with replacement for partial codepoints
// on the leading edge — acceptable for diagnostic surfacing).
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
      // Reader released or stream errored — nothing to do; the tail keeps
      // whatever was buffered up to that point.
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already released */
      }
    }
  })();
  return {
    read() {
      return new TextDecoder('utf-8', { fatal: false }).decode(ring);
    },
  };
}

async function* streamReader(
  stream: ReadableStream<Uint8Array>,
): AsyncIterable<Uint8Array> {
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) yield value;
    }
  } finally {
    reader.releaseLock();
  }
}
