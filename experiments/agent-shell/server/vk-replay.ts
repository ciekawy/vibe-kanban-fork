// VIB-159 — read-only replay of a Vibe Kanban session as AG-UI events.
//
// VK persists per-process JSONL logs at:
//   <vkDir>/<2-char-prefix>/<session_uuid>/processes/<process_uuid>.jsonl
//
// (See `crates/utils/src/execution_logs.rs` for the writer + spike notes
// at `.holicode/specs/agent-shell/spike-vk-session-import.md` §2.4.)
//
// Per-line envelope shape (only `Stdout` / `Stderr` are persisted to disk;
// `JsonPatch` / `SessionId` / `MessageId` / `Ready` / `Finished` are
// routed elsewhere by VK's `spawn_stream_raw_logs_to_storage`):
//
//   {"Stdout":"<chunk-of-bytes-from-the-executor's-stdout>"}
//   {"Stderr":"<chunk-of-bytes-from-the-executor's-stderr>"}
//
// **Critical: a single Stdout envelope does NOT correspond to a single
// stream-json line.** VK chunks at the executor's pipe-write boundaries,
// so a long stream-json line (e.g., a `control_response` with a 4-5 KB
// commands payload) can span 2-3 envelopes before the closing `\n`. We
// reuse `parser.ts`'s `LineBuffer` to reassemble the line stream — the
// same code path the live runtime uses — so any oversize / multi-byte /
// trailing-partial behaviour matches.
//
// **Scope (v1 — Claude executor only)**: agent-shell's Emitter consumes
// `claude --output-format=stream-json` lines verbatim. For Claude VK
// sessions this is the cleanest path: feed the reassembled lines through
// the same `Emitter` the live route uses. Codex / Gemini / OpenCode
// envelopes carry JSON-RPC or other shapes that the parser doesn't
// recognise (per `parser.ts:78-84`, lines without a string `type` field
// are rejected). Those sessions still receive `RunStarted` + `RunFinished`
// brackets per process plus a `Custom { name: 'vk_replay_skipped' }`
// notice so the UI can show "executor not yet supported" without
// crashing. Multi-executor support is a follow-up.
//
// User prompts: the live agent-shell runtime gets user prompts via
// POST /messages (which writes the user TextMessage triple to the JSONL
// log). VK does NOT echo the user's `-p` prompt back via stream-json, so
// they're missing from the JSONL; they live in
// `coding_agent_turns.prompt` in VK's SQLite DB. **However**, when a VK
// turn replays a previous conversation (e.g., `claude --resume`), the
// CLI emits `{"type":"user","message":{"content":"..."}}` lines for each
// user turn in the history. We harvest those: any `user` line whose
// `message.content` is a plain string (or contains `text` blocks) is
// surfaced as a synthetic user TextMessage triple BEFORE feeding the
// line into the Emitter (which only handles `tool_result` content
// blocks). This means:
//   * Sessions started by `vibe-kanban` workspaces show their user
//     prompts when Claude was resumed mid-conversation (the common case
//     for any VK session past turn 1).
//   * The very FIRST user prompt of a brand-new session (turn 1, no
//     resume) is still missing — that lives only in the DB. Acceptable
//     trade-off for v1; a v2 may add a thin DB read.

import { stat } from 'node:fs/promises';
import { Emitter } from './agui.ts';
import { LineBuffer, type LineParseResult } from './parser.ts';
import { listVkProcesses } from './vk-sessions.ts';
import type { AgUiEvent } from '../shared/agui-types.ts';

// Stream-json `type` values that indicate a Claude executor. If we see
// at least one of these in a process JSONL the line stream is "Claude-
// shaped" and the per-process emitter has produced (or will produce)
// real AG-UI events. If we see none after the whole process stream, we
// fall back to a `vk_replay_skipped` Custom notice for that process.
const CLAUDE_LINE_TYPES = new Set<string>([
  'system',
  'assistant',
  'user',
  'stream_event',
  'result',
  'rate_limit_event',
  'control_response',
]);

// Default model context window when a `system { subtype: 'init' }` line
// doesn't carry one. Matches `context-usage.ts`'s default for live runs;
// the gauge is a derived signal, not a correctness gate.
const DEFAULT_MODEL_CONTEXT_WINDOW = 200_000;

export interface ReplayVkSessionOpts {
  // Maximum bytes to read for any single VK process JSONL. Defends against
  // a runaway session log accidentally chewing the whole event loop. A
  // single VK turn is typically ≤ 5 MB; 64 MB caps the worst case ~10×.
  maxProcessBytes?: number;
}

const DEFAULT_MAX_PROCESS_BYTES = 64 * 1024 * 1024;

// Async generator yielding the AG-UI event sequence for a VK session.
// Per process (one VK `codingagent` run = one turn from the user's
// perspective), we emit:
//   1. RunStarted{threadId: sessionId, runId: 'vk-replay-<processId>'}
//   2. (if Claude-shaped) per-line AG-UI events from the live `Emitter`
//      + synthetic user TextMessages harvested from `user` lines
//   3. (if non-Claude) Custom{name:'vk_replay_skipped', value:{...}}
//   4. RunFinished{outcome:success} (or RunError if VK envelope marked
//      failure) — synthesised when the underlying stream didn't already
//      produce one
//
// Then a single closing pair so the reducer lands ready:
//   RunStarted{runId:'vk-replay-terminal'} + RunFinished{success}
export async function* replayVkSession(
  vkDir: string,
  sessionId: string,
  opts: ReplayVkSessionOpts = {},
): AsyncGenerator<AgUiEvent> {
  const processes = await listVkProcesses(vkDir, sessionId);
  if (processes.length === 0) {
    // Empty / missing session — still emit a terminal pair so the
    // reducer reaches a stable ready state. Mirrors the native disk-
    // restore branch's behaviour for an unknown id.
    yield { type: 'RunStarted', threadId: sessionId, runId: 'vk-replay-terminal' };
    yield {
      type: 'RunFinished',
      runId: 'vk-replay-terminal',
      outcome: { type: 'success' },
    };
    return;
  }
  for (const proc of processes) {
    yield* replayVkProcess(proc.path, sessionId, proc.processId, opts);
  }
  yield { type: 'RunStarted', threadId: sessionId, runId: 'vk-replay-terminal' };
  yield {
    type: 'RunFinished',
    runId: 'vk-replay-terminal',
    outcome: { type: 'success' },
  };
}

// Per-process replay. Exposed for unit tests that want to assert the
// per-turn emission without the per-session terminal pair.
export async function* replayVkProcess(
  jsonlPath: string,
  sessionId: string,
  processId: string,
  opts: ReplayVkSessionOpts = {},
): AsyncGenerator<AgUiEvent> {
  const runId = `vk-replay-${processId}`;
  yield { type: 'RunStarted', threadId: sessionId, runId };

  const buffered: AgUiEvent[] = [];
  const emitter = new Emitter({
    threadId: sessionId,
    runId,
    sink: (ev) => buffered.push(ev),
    modelContextWindow: DEFAULT_MODEL_CONTEXT_WINDOW,
  });

  let sawClaudeLine = false;
  let userMsgIdx = 0;
  // VIB-159 R1 (review-loop fix #2) — track inner-line parse failures so
  // we can surface a `vk_replay_incomplete` diagnostic when a Claude
  // process log was truncated or has corrupt tail bytes. Without this
  // signal, a partially-written log silently replays as a clean success
  // (the synthetic terminal at the end of the function defaults to
  // `success` when no `result` line landed). The diagnostic doesn't
  // change the outcome (`success` is still the safe default per spike
  // §4 — we have no DB-side `execution_processes.status` to consult)
  // but it lets the UI render a "transcript may be truncated" hint.
  let invalidInnerLines = 0;
  let oversizeInnerLines = 0;

  // We yield events incrementally so the SSE channel can flush each one.
  // The buffered/drain pattern is the cheapest way to interleave:
  // emitter.emit() pushes 0..N events synchronously; we drain after each
  // input line so the generator yields in stream order.
  const drain = function* (): Generator<AgUiEvent> {
    while (buffered.length > 0) {
      const ev = buffered.shift();
      if (ev) yield ev;
    }
  };

  // VIB-159 R1 — per-line accounting helper. Tracks `sawClaudeLine` for
  // the executor-detection gate AND `invalidInnerLines` /
  // `oversizeInnerLines` for the truncation diagnostic. Centralises the
  // counter updates so the three parse-feed sites (main loop, decoder
  // flush, innerBuffer.flush) stay consistent.
  const accountForLine = (lineRes: LineParseResult): void => {
    if (lineRes.kind === 'valid') {
      if (CLAUDE_LINE_TYPES.has(lineRes.line.type)) sawClaudeLine = true;
    } else if (lineRes.reason === 'oversize') {
      oversizeInnerLines += 1;
    } else {
      invalidInnerLines += 1;
    }
  };

  // Stream the file line-by-line. Bun.file's stream() reader keeps memory
  // bounded; we additionally cap total bytes via `maxProcessBytes` so a
  // pathological file doesn't OOM the process.
  const file = Bun.file(jsonlPath);
  const fileSize = await safeFileSize(jsonlPath);
  const maxBytes = opts.maxProcessBytes ?? DEFAULT_MAX_PROCESS_BYTES;
  if (fileSize > maxBytes) {
    yield {
      type: 'Custom',
      name: 'vk_replay_skipped',
      value: {
        processId,
        runId,
        reason: 'process_log_too_large',
        sizeBytes: fileSize,
        maxBytes,
      },
    };
    yield { type: 'RunFinished', runId, outcome: { type: 'success' } };
    return;
  }

  // VK envelope splitter: one JSON object per JSONL line, but the
  // Stdout payload string may itself span multiple stream-json lines
  // (chunked at executor pipe-write boundaries; the inner JSON CAN be
  // larger than one envelope). Reuse `LineBuffer` to reassemble the
  // stream-json line stream.
  const innerBuffer = new LineBuffer();
  const stream = file.stream();
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let envelopeBuffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      envelopeBuffer += decoder.decode(value, { stream: true });
      let nlIdx = envelopeBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const envLine = envelopeBuffer.slice(0, nlIdx);
        envelopeBuffer = envelopeBuffer.slice(nlIdx + 1);
        nlIdx = envelopeBuffer.indexOf('\n');
        if (envLine.length === 0) continue;
        const result = decodeEnvelope(envLine);
        if (result.kind === 'stdout') {
          const parsed = innerBuffer.push(
            new TextEncoder().encode(result.payload),
          );
          for (const lineRes of parsed) {
            accountForLine(lineRes);
            const userEvents = handleParsedLine(
              lineRes,
              emitter,
              runId,
              () => userMsgIdx++,
            );
            for (const ev of userEvents) yield ev;
            yield* drain();
          }
        } else if (result.kind === 'stderr') {
          // Surface stderr as a Custom event so the UI can show CLI
          // noise without it polluting the message stream. Trimmed at
          // 1 KB per envelope to bound memory; long stderr bursts (rare)
          // get truncated rather than ballooning the wire.
          const text = result.payload.length > 1024
            ? result.payload.slice(0, 1024) + '…[truncated]'
            : result.payload;
          yield {
            type: 'Custom',
            name: 'vk_stderr',
            value: { runId, processId, text },
          };
        }
        // Other envelope variants are skipped — the live VK writer
        // doesn't put them on disk anyway, but we tolerate them.
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already cancelled */
    }
  }
  // Decoder/buffer flush — surface any trailing partial line.
  envelopeBuffer += decoder.decode();
  if (envelopeBuffer.length > 0) {
    const result = decodeEnvelope(envelopeBuffer);
    if (result.kind === 'stdout') {
      const parsed = innerBuffer.push(
        new TextEncoder().encode(result.payload),
      );
      for (const lineRes of parsed) {
        accountForLine(lineRes);
        const userEvents = handleParsedLine(
          lineRes,
          emitter,
          runId,
          () => userMsgIdx++,
        );
        for (const ev of userEvents) yield ev;
        yield* drain();
      }
    }
  }
  // Flush any in-progress inner line (no trailing newline).
  for (const lineRes of innerBuffer.flush()) {
    accountForLine(lineRes);
    const userEvents = handleParsedLine(
      lineRes,
      emitter,
      runId,
      () => userMsgIdx++,
    );
    for (const ev of userEvents) yield ev;
    yield* drain();
  }

  if (!sawClaudeLine) {
    // Non-Claude executor (or empty / corrupt log). Surface a notice so
    // the UI can show "executor not yet supported" rather than a silent
    // empty bubble. The process still gets a clean RunFinished bracket
    // below so the reducer doesn't strand `isRunning = true`.
    yield {
      type: 'Custom',
      name: 'vk_replay_skipped',
      value: {
        processId,
        runId,
        reason: 'no_claude_lines',
      },
    };
  }

  // VIB-159 R1 (review-loop fix #2) — diagnostic for an incomplete /
  // truncated Claude log. We surface the notice when:
  //   • the process is Claude-shaped (we did see at least one Claude
  //     `type` line, so it's not a non-Claude executor — that case is
  //     handled by `vk_replay_skipped` above);
  //   • AND the Emitter never reached a finalised state (no `result`
  //     line landed — the live emitter only finalises on `result`),
  //     OR we observed at least one invalid / oversize inner-stream
  //     line during replay (= corrupt bytes in the log).
  // The synthetic RunFinished below stays `success` because we have no
  // DB-side `execution_processes.status` to consult (per spike §4 the
  // `success` default is the safe choice when status is unknown), but
  // the diagnostic Custom event lets the UI render a "transcript may
  // be truncated" hint so the user knows the bubble might be missing
  // its tail.
  const incomplete = sawClaudeLine && !emitter.isFinalised();
  if (incomplete || invalidInnerLines > 0 || oversizeInnerLines > 0) {
    if (sawClaudeLine) {
      yield {
        type: 'Custom',
        name: 'vk_replay_incomplete',
        value: {
          processId,
          runId,
          // True when the Claude `result` line was missing entirely
          // (the most common truncation cause: log was killed before
          // the closing `result` line could flush). Distinguishes
          // "no terminator" from "had bad bytes mid-stream".
          missingResult: incomplete,
          invalidLines: invalidInnerLines,
          oversizeLines: oversizeInnerLines,
        },
      };
    }
  }

  // If Claude's `result` line landed, the Emitter has already produced a
  // RunFinished or RunError. If the process log is truncated / never had
  // a `result` line / is non-Claude, we synthesise one so each turn ends
  // cleanly bracketed. RunStarted + RunFinished pairing per turn is what
  // the reducer's currentRunHasContent + lastTurn book-keeping expects.
  if (!emitter.isFinalised()) {
    yield {
      type: 'RunFinished',
      runId,
      outcome: { type: 'success' },
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers.

interface DecodedEnvelope {
  kind: 'stdout' | 'stderr' | 'other';
  payload: string;
}

// VK envelope variants are JSON-encoded `LogMsg` enum members from
// `crates/utils/src/log_msg.rs`. The Stdout/Stderr variants serialise
// as `{"Stdout": "..."}` / `{"Stderr": "..."}`. Anything else (including
// the Ready/Finished sentinels which serialise as bare JSON strings)
// is collapsed into 'other' — the disk writer doesn't emit those, but
// we tolerate them for forward-compat with future VK changes.
function decodeEnvelope(line: string): DecodedEnvelope {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return { kind: 'other', payload: '' };
  }
  if (typeof obj !== 'object' || obj === null) {
    return { kind: 'other', payload: '' };
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec.Stdout === 'string') {
    return { kind: 'stdout', payload: rec.Stdout };
  }
  if (typeof rec.Stderr === 'string') {
    return { kind: 'stderr', payload: rec.Stderr };
  }
  return { kind: 'other', payload: '' };
}

// Routes a single parsed stream-json line through the Emitter and (for
// `user` lines with plain-text content) emits a synthetic user
// TextMessage triple BEFORE the emitter call so the user bubble lands
// in source order ahead of the next assistant message. Returns the
// pre-emitter user events; the post-emitter events are drained via
// `buffered`.
function handleParsedLine(
  result: LineParseResult,
  emitter: Emitter,
  runId: string,
  nextUserIdx: () => number,
): AgUiEvent[] {
  if (result.kind !== 'valid') return [];
  const line = result.line;
  const userEvents: AgUiEvent[] = [];
  if (line.type === 'user') {
    const text = extractUserText(line);
    if (text.length > 0) {
      const messageId = `vk-user-${runId}-${nextUserIdx()}`;
      userEvents.push({ type: 'TextMessageStart', messageId, role: 'user' });
      userEvents.push({ type: 'TextMessageContent', messageId, delta: text });
      userEvents.push({ type: 'TextMessageEnd', messageId });
    }
  }
  // Always feed to emitter — for `user` lines the existing handler
  // surfaces tool_result blocks, which is orthogonal to the synthetic
  // user-text triple emitted above. For all other types, this is the
  // standard emit path.
  emitter.emit(line);
  return userEvents;
}

// Extract user-message plain text from a Claude `user` stream-json line.
// Two shapes are observed in real VK Claude session JSONLs:
//   1. content: "<plain string>"   (most common — a resumed user turn)
//   2. content: [{type:"text",text:"..."}, {type:"tool_result",...}, ...]
// Tool-result blocks are skipped here (the live emitter handles those).
function extractUserText(line: Record<string, unknown>): string {
  const msg = line.message as Record<string, unknown> | undefined;
  if (!msg) return '';
  const content = msg.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as Record<string, unknown>).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      out += (block as { text: string }).text;
    }
  }
  return out;
}

async function safeFileSize(path: string): Promise<number> {
  try {
    const s = await stat(path);
    return s.size;
  } catch {
    return 0;
  }
}
