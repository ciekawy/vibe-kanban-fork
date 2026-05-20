// VIB-196 — opencode-specific JSONL line parser.
//
// `opencode run --format json` writes one JSON event per line directly to
// stdout. Unlike `agy` (side-file transcript discovery) and Claude
// (provider-native stream-json), OpenCode's vocabulary is its own — we
// translate each event into the Claude `stream_event` / `user` line family
// so the existing `parser.parseLine` → `Emitter` pipeline produces the
// same AG-UI events as a Claude turn (structural UI equivalence).
//
// Full mapping doc: `opencode-transcript-MAPPING.md` adjacent to this
// file. The short version:
//
//   - `step_start` → no emission. Lazy-opens the host message on first
//     content event (`text` / `reasoning` / `tool_use`). Multiple steps
//     within a single `opencode run` invocation reuse the SAME upstream
//     `messageID`, so the synthesised host id stays stable across steps
//     within one assistant message.
//   - `text` (any phase — `commentary` or `final_answer`) → synthesised
//     `content_block_start{text}` + `text_delta` + `content_block_stop`.
//     Multiple text blocks under one host id collapse into one bubble
//     via the Emitter's reducer rules (`agui.ts`).
//   - `reasoning` → `content_block_start{thinking}` + `thinking_delta` +
//     `content_block_stop`. The Emitter translates that into the same
//     `Custom{name:"thinking"}` events Claude produces.
//   - `tool_use` (atomic — input AND output bundled with
//     `state.status === "completed"`) → BOTH the dispatch triple
//     (`content_block_start{tool_use,id,name}` + `input_json_delta` +
//     `content_block_stop`) AND the matching `user{tool_result}` line.
//     The single OpenCode event yields a complete tool-card cycle.
//   - `step_finish` → no per-step emission. Terminal `step_finish` is
//     part of the synthesiseStream loop's terminal close (`message_stop`
//     + `result/success` or `result/error`).
//   - Unknown event types → skipped with documented rationale; the
//     stream survives forwards-compat for future OpenCode releases.
//
// Synthesising one-layer-below the executor adapter (JSONL, not AG-UI)
// keeps tool-card aggregation, context-usage handling, and the reducer
// rules shared with Claude — structural UI equivalence by construction.
// Mirrors the design of agy-transcript.ts (VIB-194).

import {
  blockStopLine,
  chunkText,
  jsonl,
  messageStartLine,
  textBlockStartLine,
  textDeltaLine,
  thinkingDeltaLine,
  type ParseState,
} from './event-sources.ts';

/** Cap on tool-result content sent through synthesised `user` lines.
 *  Stays well below the parser's 16 MiB line cap (room for JSON-escape
 *  expansion + the envelope) while preserving enough output for the UI
 *  to render a useful tool card. The UI already supports collapse /
 *  expand for long bodies. Same value as the agy adapter for symmetry. */
export const MAX_TOOL_RESULT_CHARS = 256 * 1024;

/** Shape of a single OpenCode `run --format json` line. Only fields we
 *  read are typed; unknown fields are tolerated (forwards-compat for
 *  OpenCode upgrades). */
export interface OpencodeLine {
  type?: string;
  timestamp?: number;
  sessionID?: string;
  part?: OpencodePart;
}

export interface OpencodePart {
  id?: string;
  type?: string;
  messageID?: string;
  sessionID?: string;
  // For `text` and `reasoning` parts.
  text?: string;
  // For `text` parts — `commentary` vs `final_answer` (informational).
  metadata?: {
    openai?: { itemId?: string; phase?: string };
    anthropic?: { itemId?: string; phase?: string };
    [provider: string]: unknown;
  };
  // For `tool_use` parts.
  tool?: string;
  callID?: string;
  state?: {
    status?: string;
    input?: unknown;
    output?: string | unknown;
    metadata?: Record<string, unknown>;
    title?: string;
    time?: { start?: number; end?: number };
  };
  // For `step_finish` parts.
  reason?: string;
  tokens?: {
    total?: number;
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { write?: number; read?: number };
  };
  cost?: number;
}

/** Per-turn parser state, separate from the universal `ParseState` so
 *  the line parser can carry opencode-specific bookkeeping (schema
 *  sniff, monotonic block index). */
interface OpencodeParserState {
  /** Set true on first compatible line; if a line is the wrong shape
   *  we set `incompatibleSchema` and stop emitting (graceful
   *  degradation — caller's plain-text fallback path takes over). */
  schemaCompatible: boolean;
  incompatibleSchema: boolean;
  /** Monotonic content-block index for the synthesised stream. Each
   *  Claude content block (text / thinking / tool_use) gets its own
   *  index; we never reuse one. */
  nextBlockIndex: number;
}

/** Build a stateful `parseLine` closure for one turn. The wrapping
 *  function (rather than a single-shot factory) lets the closure carry
 *  opencode-specific bookkeeping that `ParseState` deliberately does
 *  NOT expose (the universal state stays executor-agnostic). */
export function makeOpencodeLineParser(): (
  line: string,
  state: ParseState,
) => Iterable<Uint8Array> {
  const opencodeState: OpencodeParserState = {
    schemaCompatible: false,
    incompatibleSchema: false,
    nextBlockIndex: 0,
  };
  return function parseOpencodeLine(
    line: string,
    state: ParseState,
  ): Iterable<Uint8Array> {
    return parseOpencodeLineImpl(line, state, opencodeState);
  };
}

function* parseOpencodeLineImpl(
  line: string,
  state: ParseState,
  opencodeState: OpencodeParserState,
): Iterable<Uint8Array> {
  if (opencodeState.incompatibleSchema) return;

  // Trim — `opencode run` sometimes prints a non-JSON terminator line
  // (`Shell cwd was reset to <path>`) AFTER the last JSONL line. We
  // tolerate non-JSON lines by skipping them; the schema sniff below
  // catches structural drift but not "extra trailing text" cases.
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  if (!trimmed.startsWith('{')) return;

  let parsed: OpencodeLine;
  try {
    parsed = JSON.parse(trimmed) as OpencodeLine;
  } catch {
    // A non-JSON line in the JSONL stream is anomalous (or trailing
    // shell-cwd text). Log-and-skip rather than tear down the whole
    // stream — opencode may emit a debug line in a future version.
    return;
  }
  if (parsed === null || typeof parsed !== 'object') return;

  // Schema sniff: every well-formed OpenCode line carries `type` and
  // `part`. If we see something that doesn't look like the documented
  // shape AT ALL, treat as incompatible.
  if (!opencodeState.schemaCompatible) {
    if (
      typeof parsed.type === 'string' &&
      parsed.part &&
      typeof parsed.part === 'object'
    ) {
      opencodeState.schemaCompatible = true;
    } else {
      opencodeState.incompatibleSchema = true;
      return;
    }
  }

  const part = parsed.part ?? {};

  switch (parsed.type) {
    case 'step_start':
      // No-op — host message opens lazily on first content event.
      // Future enhancement: surface `part.snapshot` as a tool-card
      // metadata for visibility into opencode's per-step git snapshots.
      return;

    case 'text':
      yield* emitText(part, state, opencodeState);
      return;

    case 'reasoning':
      yield* emitReasoning(part, state, opencodeState);
      return;

    case 'tool_use':
      yield* emitToolUse(part, state, opencodeState);
      return;

    case 'step_finish':
      // No per-step emission. The terminal close in
      // `synthesiseOpencodeStream` handles `message_stop` + result line.
      return;

    default:
      // Unknown event types — skipped silently. Forward-compat: if
      // OpenCode adds new event types (e.g. `question.asked` per
      // VIB-187), they fall through here without breaking the turn.
      // Logging happens at the host adapter level so we don't spam
      // stderr on every unknown line.
      return;
  }
}

function* emitText(
  part: OpencodePart,
  state: ParseState,
  opencodeState: OpencodeParserState,
): Iterable<Uint8Array> {
  const text = typeof part.text === 'string' ? part.text : '';
  if (text.length === 0) return;

  // Lazy-open the host message on first content event.
  if (!state.messageStarted) {
    yield messageStartLine(state.messageId);
    state.messageStarted = true;
  }

  const idx = opencodeState.nextBlockIndex++;
  yield textBlockStartLine(idx);
  // Keep `state.textBlockOpened` in sync so the source's terminal logic
  // doesn't double-close. We close the block ourselves before returning.
  state.textBlockOpened = true;
  for (const slice of chunkText(text)) {
    if (slice.length === 0) continue;
    yield textDeltaLine(slice, idx);
    state.emittedAny = true;
  }
  yield blockStopLine(idx);
  state.textBlockOpened = false;
}

function* emitReasoning(
  part: OpencodePart,
  state: ParseState,
  opencodeState: OpencodeParserState,
): Iterable<Uint8Array> {
  const text = typeof part.text === 'string' ? part.text : '';
  if (text.length === 0) return;

  if (!state.messageStarted) {
    yield messageStartLine(state.messageId);
    state.messageStarted = true;
  }

  const idx = opencodeState.nextBlockIndex++;
  yield jsonl({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'thinking' },
    },
  });
  for (const slice of chunkText(text)) {
    if (slice.length === 0) continue;
    yield thinkingDeltaLine(slice, idx);
    state.emittedAny = true;
  }
  yield blockStopLine(idx);
}

function* emitToolUse(
  part: OpencodePart,
  state: ParseState,
  opencodeState: OpencodeParserState,
): Iterable<Uint8Array> {
  // OpenCode bundles input + output in one event (`state.status ===
  // "completed"`). We synthesise BOTH the dispatch triple AND the
  // result line from the same source event. Tool dispatches that are
  // still in flight (e.g. `state.status === "running"`) are skipped —
  // the PoC waits for the completed event before surfacing the card.
  const status = part.state?.status;
  if (status !== 'completed') return;

  const name = typeof part.tool === 'string' ? part.tool : 'unknown';
  // Prefer OpenCode's own `callID` for traceability; fall back to a
  // synthesised id if it's missing (defensive — observed live, every
  // event has callID, but the parser should not crash if a future
  // shape change drops it).
  const toolCallId =
    typeof part.callID === 'string' && part.callID.length > 0
      ? part.callID
      : `opencode-tc-${opencodeState.nextBlockIndex}-${Date.now()}`;
  const args = part.state?.input ?? null;
  const argsJson = safeStringify(args);

  if (!state.messageStarted) {
    yield messageStartLine(state.messageId);
    state.messageStarted = true;
  }

  const idx = opencodeState.nextBlockIndex++;
  yield jsonl({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'tool_use', id: toolCallId, name },
    },
  });
  if (argsJson.length > 0) {
    yield jsonl({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: idx,
        delta: { type: 'input_json_delta', partial_json: argsJson },
      },
    });
  }
  yield blockStopLine(idx);
  state.emittedAny = true;

  // Tool result — paired immediately since the data is bundled.
  const rawOutput = part.state?.output;
  const outputStr =
    typeof rawOutput === 'string'
      ? rawOutput
      : rawOutput === undefined
        ? ''
        : safeStringify(rawOutput);
  const truncated =
    outputStr.length > MAX_TOOL_RESULT_CHARS
      ? outputStr.slice(0, MAX_TOOL_RESULT_CHARS) + '\n\n[…truncated]'
      : outputStr;
  yield jsonl({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolCallId,
          content: truncated,
        },
      ],
    },
  });
  state.emittedAny = true;
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v ?? null);
  } catch {
    return '""';
  }
}
