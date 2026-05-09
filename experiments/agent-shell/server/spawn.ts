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
}

const KILL_GRACE_MS = 2000;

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

  // stderr is `inherit` for v0.1 so a noisy CLI cannot fill an unread pipe
  // and deadlock the child waiting on stdout. T3 will reintroduce a piped
  // stderr with a small ring-buffer tail to feed AG-UI `RunError` payloads.
  const proc = Bun.spawn([env.claudeBin, ...args], {
    cwd: opts.cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });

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
    async cancel() {
      // Replay can't be cancelled; it ends with the controller.close().
    },
    dispose() {},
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
