// VIB-195 — OpenAI Codex CLI (`codex`) executor adapter.
//
// Spawn the wrapper script `.holicode/scripts/codex-exec.sh` with the
// turn's prompt + cwd + model + effort, then translate codex's JSONL
// event stream (on stdout) into Claude-shaped stream-json that flows
// through the existing parser → Emitter pipeline. The seam is the same
// `parseLine` shape used by `agy-transcript.ts` so tool-card
// aggregation, context-usage handling, and reducer rules stay shared.
//
// PoC scope per VIB-195 — what we DO NOT do yet:
//   - Multi-turn resume via `codex exec resume <thread_id>` (followup).
//   - MCP passthrough (codex `config.toml` handles its own MCP layer).
//   - Reasoning-text surfacing (codex doesn't emit reasoning content
//     via `exec --json`; only `reasoning_output_tokens` count lands on
//     `turn.completed.usage`). Followup: vib-195-followup-thinking.

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { env } from "./env.ts";
import type { SpawnHandle, SpawnOpts } from "./spawn.ts";
import {
  blockStopLine,
  MAX_DELTA_CHARS,
  messageStartLine,
  messageStopLine,
  resultErrorLine,
  resultSuccessLine,
  stdoutJsonlSource,
  textBlockStartLine,
  type EventSource,
  type ParseState,
} from "./event-sources.ts";
import { makeCodexLineParser } from "./codex-transcript.ts";

const KILL_GRACE_MS = 2000;
const STDERR_TAIL_BYTES = 8 * 1024;

export { MAX_DELTA_CHARS };

/** Resolve the wrapper relative to the repo root. `import.meta.dir` here
 *  is `<repo>/experiments/agent-shell/server`; three levels up gets the
 *  repo root, then into `.holicode/scripts/`. */
function defaultWrapperPath(): string {
  return resolve(
    import.meta.dir,
    "..",
    "..",
    "..",
    ".holicode/scripts/codex-exec.sh",
  );
}

export function spawnCodex(opts: SpawnOpts): SpawnHandle {
  const wrapper = env.codexWrapper ?? defaultWrapperPath();
  const args: string[] = ["--prompt", opts.prompt];
  if (opts.cwd) args.push("--cwd", opts.cwd);
  const model = opts.model ?? env.codexModel;
  if (model) args.push("--model", model);
  // VIB-114-style effort passthrough. `effort: 'off'` is a sentinel
  // (same as Claude) that drops the flag for this turn even when
  // CODEX_EFFORT is set. Otherwise per-turn opts.effort wins, then env.
  const effort =
    opts.effort !== undefined
      ? opts.effort === "off"
        ? undefined
        : opts.effort
      : env.codexEffort;
  if (effort) args.push("--effort", effort);
  if (env.codexSandbox) args.push("--sandbox", env.codexSandbox);

  const argv: readonly string[] = Object.freeze([wrapper, ...args]);

  console.log(`[agent-shell] spawning codex wrapper: ${argv.join(" ")}`);

  const proc = Bun.spawn([wrapper, ...args], {
    cwd: opts.cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  // The wrapper script redirects stdin from /dev/null already, but
  // close ours immediately as belt-and-braces — codex shouldn't get
  // any unexpected bytes from our side.
  void (async () => {
    try {
      await proc.stdin.end();
    } catch {
      /* already closed */
    }
  })();

  const stderrTail = startStderrDrain(
    proc.stderr as ReadableStream<Uint8Array>,
  );

  let killed = false;
  const exited = (async () => {
    const code = await proc.exited;
    return { code, signal: null };
  })();

  const messageId = `codex-${randomUUID()}`;

  return {
    stdout: synthesiseStream({
      stdout: proc.stdout as ReadableStream<Uint8Array>,
      messageId,
      exited: proc.exited,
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
        proc.kill("SIGTERM");
      } catch {
        /* gone */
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
      // No additional resources beyond what Bun handles.
    },
  };
}

/** PoC stream synthesis for codex: consume stdout JSONL line-by-line,
 *  translate each event into Claude-shaped stream-json via the
 *  per-turn parser, and emit terminal `message_stop` + `result/*`
 *  lines once the process exits. Mirrors `synthesiseStream` in
 *  spawn-agy.ts so any cross-executor regression that affects the
 *  closing handshake gets caught in both adapters. */
export async function* synthesiseStream(input: {
  stdout: ReadableStream<Uint8Array>;
  messageId: string;
  exited: Promise<number>;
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

  const source: EventSource = stdoutJsonlSource({
    stdout: input.stdout,
    parseLine: makeCodexLineParser(),
    messageId: input.messageId,
    state,
    isCancelled: input.isCancelled,
  });

  for await (const chunk of source.stream) {
    if (input.isCancelled?.()) return;
    yield chunk;
  }

  const exitCode = await input.exited;

  if (input.isCancelled?.()) return;

  if (state.emittedAny) {
    // Close any blocks the parser left open. The codex parser closes
    // each block at the end of its emission, so `textBlockOpened`
    // should be false here — but we mirror agy's defensive close so a
    // future parser bug doesn't dangle a block in the UI.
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
      const tailText = input.stderrTail() || `codex exited ${exitCode}`;
      yield resultErrorLine(tailText);
    }
    return;
  }

  // No events reached us. Two cases:
  //   (a) auth lapsed / quota / rate-limit — codex exits non-zero
  //       with a stderr banner; we surface it as RunError.
  //   (b) graceful empty turn — codex exited 0 with no events. This
  //       is the silent-failure mode VIB-194 #9 documented for agy;
  //       codex 0.130.0 does NOT exhibit it in our probes, but we
  //       guard defensively. Open + close an empty text block so the
  //       Emitter reaches a consistent final state, then emit
  //       result/success.
  if (exitCode === 0) {
    yield messageStartLine(input.messageId);
    yield textBlockStartLine(0);
    yield enc.encode(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "" },
        },
      }) + "\n",
    );
    yield blockStopLine(0);
    yield messageStopLine();
    yield resultSuccessLine();
    return;
  }

  const tailText = input.stderrTail() || `codex exited ${exitCode}`;
  yield resultErrorLine(tailText);
}

// Suppress unused-name warning for the encoder helper kept for parity
// with spawn-agy's shape. Removed in this revision; kept as a marker so
// a future maintainer comparing the two files sees the diff explicitly.
void MAX_DELTA_CHARS;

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
      return new TextDecoder("utf-8", { fatal: false }).decode(ring);
    },
  };
}

