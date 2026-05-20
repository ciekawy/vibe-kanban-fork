import type { Subprocess } from 'bun';
import { env } from './env.ts';
import type { ExecutorName } from './executor-registry.ts';
import { spawnAgy } from './spawn-agy.ts';
import { spawnOpencode } from './spawn-opencode.ts';
import { spawnCodex } from './spawn-codex.ts';

export interface SpawnOpts {
  cwd: string;
  prompt: string;
  sessionId?: string;
  // VIB-197 — per-session executor selector. When provided, wins over
  // `env.executor`. The route layer always passes the session's stored
  // executor field; the env path is preserved as the fallback default
  // for unit tests and the legacy startup-time dev workflow (fresh
  // sessions inherit `env.executor` if the body omits `executor`).
  executor?: ExecutorName;
  // VIB-136 — per-turn overrides for `--model` / `--effort`. When set,
  // they win over the corresponding `CLAUDE_MODEL` / `CLAUDE_EFFORT`
  // env defaults. `effort: 'off'` is a sentinel meaning "drop the flag
  // for this turn even if the env has one set" (lets the operator
  // disable forced reasoning from the UI without unsetting env vars).
  model?: string;
  effort?: string;
  // VIB-128 — when `true`, pass `--resume <sessionId>` instead of
  // `--session-id <sessionId>`. The latter only works for the FIRST spawn
  // of a given UUID; once claude has persisted the session to
  // `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`, a second
  // `--session-id <same-uuid>` errors with `Session ID already in use`.
  // The route layer flips a per-agent-shell-session flag after the first
  // successful spawn so subsequent turns use `--resume`.
  resume?: boolean;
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
  // VIB-128 — full argv used to spawn the CLI. Logged to the session
  // JSONL on every spawn so a forensic trace shows exactly what we
  // invoked. For fixture mode this is a synthetic descriptor (the
  // fixture path) so the log line is meaningful for both modes.
  argv: readonly string[];
}

const KILL_GRACE_MS = 2000;
// Cap retained stderr at 8 KB. Enough to surface a typical claude error
// banner ("Error: invalid API key", a Node stack trace, etc.) without
// blowing up the heap when a runaway CLI floods stderr.
const STDERR_TAIL_BYTES = 8 * 1024;

export function spawnClaude(opts: SpawnOpts): SpawnHandle {
  // VIB-191 — fixture path wins for offline test compatibility (fixtures
  // are claude stream-json shaped today). For real spawns, dispatch on
  // the executor selector: `agy` → Antigravity CLI adapter; anything else
  // (default `claude`) → the existing real-Claude spawn. The function
  // name stays `spawnClaude` for caller compatibility (`routes.ts` and
  // tests import it); the dispatch happens inside.
  //
  // VIB-197 — per-session executor wins over `env.executor`. The route
  // layer passes the session's stored executor on every spawn; the env
  // default is the fallback for legacy callers (and is also what the
  // route uses to seed a session when the create-body omits `executor`).
  if (env.mockFixture) {
    return spawnFromFixture(env.mockFixture);
  }
  const executor = opts.executor ?? env.executor;
  if (executor === 'agy') {
    return spawnAgy(opts);
  }
  if (executor === 'opencode') {
    return spawnOpencode(opts);
  }
  if (executor === 'codex') {
    return spawnCodex(opts);
  }
  return spawnRealClaude(opts);
}

// VIB-128 — pure argv constructor, exported for unit testability. Keeps
// the resume / session-id branching covered by tests without spawning the
// real `claude` binary (which would be flaky in CI).
export function buildClaudeArgv(opts: SpawnOpts): string[] {
  const args = [
    "--print",
    "--verbose",
    "--output-format=stream-json",
    "--input-format=stream-json",
    "--include-partial-messages",
    "--dangerously-skip-permissions",
  ];
  const model = opts.model ?? env.claudeModel;
  if (model) args.push("--model", model);
  // VIB-114: `--effort <level>` lets the operator force higher reasoning
  // budget (e.g. `high` / `max`). Without it the CLI's per-model default
  // applies, which often skips thinking on trivial prompts.
  // VIB-136: per-turn `opts.effort` (from the UI selector) wins over the
  // env default. The string `'off'` is a sentinel that drops `--effort`
  // for this turn even when `CLAUDE_EFFORT` is set.
  const effort =
    opts.effort !== undefined
      ? opts.effort === "off"
        ? undefined
        : opts.effort
      : env.claudeEffort;
  if (effort) args.push("--effort", effort);
  if (opts.sessionId) {
    // VIB-128: `--session-id <uuid>` initialises a NEW session with the
    // given UUID and persists it under `~/.claude/projects/<encoded-cwd>/
    // <uuid>.jsonl`. Once that file exists, a second `--session-id
    // <same-uuid>` invocation errors with `Session ID already in use`.
    // For turns 2+ we use `--resume <uuid>` instead, which is the
    // documented continuation path. The route layer flips
    // `Session.claudeInitialized` after the first spawn returns, so
    // this branch picks up automatically.
    if (opts.resume) {
      args.push("--resume", opts.sessionId);
    } else {
      args.push("--session-id", opts.sessionId);
    }
  }
  return args;
}

function spawnRealClaude(opts: SpawnOpts): SpawnHandle {
  const args = buildClaudeArgv(opts);
  const argv: readonly string[] = Object.freeze([env.claudeBin, ...args]);

  // VIB-134 — surface the exact argv we are about to invoke on every
  // spawn. Pairs with the JSONL `kind: 'spawn'` line in `routes.ts` for
  // forensic visibility, but lives at the process boundary so it shows
  // up in the operator-visible server log without needing to tail the
  // session JSONL. Critical for confirming `--effort <level>` (and
  // future passthrough flags) actually reach the CLI.
  //
  // Uses the already-built `argv` (which begins with `env.claudeBin`)
  // rather than a hardcoded `claude`, so an overridden `CLAUDE_BIN`
  // (e.g. `/usr/local/bin/claude-canary`) is faithfully reflected.
  console.log(`[agent-shell] spawning: ${argv.join(" ")}`);

  // stderr is piped so the route layer can surface the tail in a
  // `RunError` payload on non-zero exit (STORY-02 Scenario 5). The pipe
  // is drained in the background — if it stayed unread, a chatty CLI
  // could fill the kernel buffer and deadlock the child waiting on
  // stdout. The reader retains only the last `STDERR_TAIL_BYTES`.
  const proc = Bun.spawn([env.claudeBin, ...args], {
    cwd: opts.cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  const stderrTail = startStderrDrain(
    proc.stderr as ReadableStream<Uint8Array>,
  );

  // v0.1: write the user turn as a single stream-json `user` message line and
  // close stdin so the CLI emits its result and exits.
  const userLine =
    JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "text", text: opts.prompt }],
      },
    }) + "\n";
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
    argv,
    stderrTail: () => stderrTail.read(),
    async cancel() {
      if (killed) return;
      killed = true;
      try {
        proc.kill("SIGTERM");
      } catch {
        /* already gone */
      }
      const t = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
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
  // Two replay modes (T7):
  //   delayMs === 0 → emit the whole fixture as a single chunk (fast path
  //                   for unit tests that don't care about pacing).
  //   delayMs >  0 → emit one fixture line per `delayMs` so an E2E test can
  //                   issue `POST /cancel` mid-stream and the cancel branch
  //                   actually interrupts playback (carry-forward from
  //                   VIB-104).
  // `cancel()` must abort an in-flight pacing delay AND close the readable
  // stream so the route's `for await (const chunk of stdout)` loop unblocks.
  const delayMs = env.mockDelayMs;
  let cancelled = false;
  let cancelSleep: (() => void) | undefined;
  let exitedResolve!: (val: {
    code: number;
    signal?: NodeJS.Signals | null;
  }) => void;
  const exited = new Promise<{ code: number; signal?: NodeJS.Signals | null }>(
    (r) => {
      exitedResolve = r;
    },
  );

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const text = await Bun.file(path).text();
        if (delayMs <= 0) {
          if (text.length > 0) {
            controller.enqueue(new TextEncoder().encode(text));
          }
          controller.close();
          return;
        }
        const enc = new TextEncoder();
        for (const line of splitLinesPreservingNewlines(text)) {
          if (cancelled) break;
          try {
            controller.enqueue(enc.encode(line));
          } catch {
            // Controller already closed (cancel() raced ahead) — stop
            // emitting. The final close below is a no-op in that case.
            break;
          }
          if (cancelled) break;
          await new Promise<void>((resolve) => {
            const t = setTimeout(() => {
              cancelSleep = undefined;
              resolve();
            }, delayMs);
            cancelSleep = () => {
              clearTimeout(t);
              cancelSleep = undefined;
              resolve();
            };
          });
        }
        try {
          controller.close();
        } catch {
          /* already closed by cancel() */
        }
      } catch (err) {
        try {
          controller.error(err);
        } catch {
          /* already closed by cancel() */
        }
      } finally {
        exitedResolve({ code: 0, signal: null });
      }
    },
  });
  return {
    stdout: streamReader(stream),
    exited,
    // Fixture mode argv — synthetic descriptor so the spawn-line log is
    // meaningful in both modes without exposing private internals.
    argv: Object.freeze(["<fixture>", path]),
    stderrTail: () => "",
    async cancel() {
      if (cancelled) return;
      cancelled = true;
      cancelSleep?.();
      // The `start` body's `controller.enqueue` / `controller.close` are
      // wrapped in try/catch, so closing here is safe even if a write is
      // pending in the same microtask.
    },
    dispose() {},
  };
}

// Splits the fixture text into individual lines, each retaining its
// trailing `\n` (or empty trailing fragment if the file ends with `\n`).
// We preserve newlines so the line buffer in `parser.ts` sees the same
// byte sequence claude would emit.
function splitLinesPreservingNewlines(text: string): string[] {
  if (text.length === 0) return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0x0a) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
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
      return new TextDecoder("utf-8", { fatal: false }).decode(ring);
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
