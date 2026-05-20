// VIB-196 — OpenCode CLI (`opencode`) executor adapter.
//
// Mirrors the architecture of `spawn-agy.ts` (VIB-191 / VIB-193 / VIB-194),
// but simpler in two important ways:
//
// 1. **No discovery layer.** OpenCode writes its JSONL event stream
//    directly to stdout — there is no side-file transcript to tail.
//    We consume stdout via the same line-iteration pattern as the
//    Claude executor (`spawnRealClaude`) and translate each event
//    into the Claude `stream_event` / `user` line family.
//
// 2. **No tool-result FIFO correlation.** OpenCode bundles tool input
//    and output in a single `tool_use` event (`state.status ===
//    "completed"`). The line parser emits BOTH the dispatch triple
//    AND the matching `user{tool_result}` line from one source event,
//    so the Emitter sees the same `ToolCallStart` / `ToolCallArgs` /
//    `ToolCallEnd` / `ToolCallResult` AG-UI sequence as Claude.
//
// PoC scope per VIB-196 — what we still DO NOT do:
//   - Multi-turn `--continue` / `--session <id>` resume (NOTE
//     vib-196-followup-1).
//   - MCP passthrough (vib-196-followup-2).
//   - `question.asked` SDK approval-request events (vib-196-followup-4) —
//     the wrapper passes `--dangerously-skip-permissions`, so
//     approvals are auto-resolved.
//   - True per-token streaming (vib-196-followup-5; OpenCode events
//     are step-level, not token-level).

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
  type ParseState,
} from './event-sources.ts';
import { makeOpencodeLineParser } from './opencode-transcript.ts';

const KILL_GRACE_MS = 2000;
const STDERR_TAIL_BYTES = 8 * 1024;

// `MAX_DELTA_CHARS` is re-exported through `event-sources.ts`; consumers
// of this module that still reference the old export keep working.
export { MAX_DELTA_CHARS };

// Resolve the wrapper relative to the repo root. `import.meta.dir` here
// is `<repo>/experiments/agent-shell/server`; three levels up gets the
// repo root.
function defaultWrapperPath(): string {
  return resolve(
    import.meta.dir,
    '..',
    '..',
    '..',
    '.holicode/scripts/opencode-exec.sh',
  );
}

export function spawnOpencode(opts: SpawnOpts): SpawnHandle {
  const wrapper = env.opencodeWrapper ?? defaultWrapperPath();
  const args: string[] = ['--prompt', opts.prompt];
  if (opts.cwd) args.push('--cwd', opts.cwd);
  // VIB-196 — per-turn model + variant overrides. `opts.model` from the
  // UI selector wins over the env default. `opts.effort` maps to
  // OpenCode's `--variant` flag (provider-specific reasoning effort).
  const model = opts.model ?? env.opencodeModel;
  if (model) args.push('--model', model);
  const variant = opts.effort && opts.effort !== 'off' ? opts.effort : undefined;
  if (variant) args.push('--variant', variant);
  if (env.opencodeThinking) args.push('--thinking');
  // NOTE(vib-196-followup-1): opts.sessionId is the HoliChat session
  // UUID, NOT an opencode session id. We do NOT pass it as --session;
  // mapping is a follow-up. Passing it naively would attempt to resume
  // a non-existent opencode session and error.

  const argv: readonly string[] = Object.freeze([wrapper, ...args]);
  console.log(`[agent-shell] spawning opencode wrapper: ${argv.join(' ')}`);

  const proc = Bun.spawn([wrapper, ...args], {
    cwd: opts.cwd,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  // opencode run reads no stdin in our usage; close it immediately.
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

  const messageId = `opencode-${randomUUID()}`;

  return {
    stdout: synthesiseOpencodeStream({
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

/** Translate OpenCode's JSONL stdout into Claude stream-json shape, line
 *  by line. The route layer's `LineBuffer` + `parser.parseLine` +
 *  `Emitter` pipeline then produces AG-UI events identically to a real
 *  Claude turn. Terminal close emits `message_stop` + `result/success`
 *  (or `result/error` on non-zero exit). */
export async function* synthesiseOpencodeStream(input: {
  stdout: ReadableStream<Uint8Array>;
  messageId: string;
  exited: Promise<number>;
  stderrTail: () => string;
  isCancelled?: () => boolean;
}): AsyncIterable<Uint8Array> {
  const state: ParseState = {
    messageId: input.messageId,
    messageStarted: false,
    textBlockOpened: false,
    emittedAny: false,
  };

  const parseLine = makeOpencodeLineParser();

  // Bun's stdout is a ReadableStream<Uint8Array>. We need newline-split
  // semantics so we feed bytes into a local line buffer, parse each
  // completed line through the OpenCode parser, and yield the
  // synthesised stream-json bytes.
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pending = '';
  const reader = input.stdout.getReader();
  try {
    while (true) {
      if (input.isCancelled?.()) return;
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      pending += decoder.decode(value, { stream: true });
      let nl = pending.indexOf('\n');
      while (nl >= 0) {
        const line = pending.slice(0, nl);
        pending = pending.slice(nl + 1);
        if (line.length > 0) {
          for (const ev of parseLine(line, state)) {
            if (input.isCancelled?.()) return;
            yield ev;
          }
        }
        nl = pending.indexOf('\n');
      }
    }
    // Drain any trailing partial line at EOF.
    pending += decoder.decode();
    if (pending.length > 0) {
      for (const ev of parseLine(pending, state)) {
        if (input.isCancelled?.()) return;
        yield ev;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }

  const exitCode = await input.exited;
  if (input.isCancelled?.()) return;

  // Terminal close — emit any pending block-close events, then
  // message_stop, then the result line.
  if (state.textBlockOpened) {
    yield blockStopLine(0);
    state.textBlockOpened = false;
  }
  if (state.messageStarted) {
    yield messageStopLine();
    state.messageStarted = false;
  }

  if (exitCode === 0) {
    if (!state.emittedAny) {
      // VIB-196 silent-failure detection: opencode exited 0 but emitted
      // no usable content. Could be: auth lapsed (provider gave back
      // empty result), unsupported model id, etc. Surface as a
      // RunError so the UI shows actionable feedback rather than an
      // empty success bubble.
      const stderr = input.stderrTail();
      const tail = stderr
        ? `opencode produced no output. stderr tail:\n${stderr}`
        : 'opencode produced no output (exit 0, empty stream)';
      yield resultErrorLine(tail);
      return;
    }
    yield resultSuccessLine();
    return;
  }

  // Non-zero exit — surface result/error with the stderr tail.
  const tailText = input.stderrTail() || `opencode exited ${exitCode}`;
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

// VIB-196 backwards-compat shim — used by unit tests that bypass real
// spawning and feed a synthetic ReadableStream of OpenCode JSONL bytes
// to verify the line-parser + terminal-close behaviour end-to-end.
//
// Signature matches the test seam pattern of `synthesiseAguiStream` in
// spawn-agy.ts so test code is structurally identical.
export async function* synthesiseAguiStreamFromOpencode(input: {
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  stderrTail: () => string;
  isCancelled?: () => boolean;
}): AsyncIterable<Uint8Array> {
  yield* synthesiseOpencodeStream({
    stdout: input.stdout,
    messageId: `opencode-${randomUUID()}`,
    exited: input.exited,
    stderrTail: input.stderrTail,
    ...(input.isCancelled ? { isCancelled: input.isCancelled } : {}),
  });
}

// Reference unused suppressors so this module is not flagged when future
// expansion adds typed-only references.
export type _UnusedSubprocessReference = Subprocess;
// Reference unused-but-imported symbols (kept for parity with spawn-agy.ts
// and easy diffing).
void textBlockStartLine;
void textDeltaLine;
void jsonl;
void messageStartLine;
void chunkText;
