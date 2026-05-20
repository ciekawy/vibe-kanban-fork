// VIB-193 / VIB-194 — agy-specific transcript-tail strategy.
//
// agy 1.0.0 writes a JSONL file at
// `~/.gemini/antigravity-cli/brain/<conversation-uuid>/.system_generated/
// logs/transcript.jsonl` for its own internal logging. Each step is one
// JSON line carrying:
//
//   { step_index, source, type, status, created_at,
//     content?, thinking?, tool_calls? }
//
// VIB-194 rewrites this parser to surface ALL user-visible events, not
// just thinking/content. The full event mapping (side-by-side with
// Claude's stream-json) is documented in `agy-transcript-MAPPING.md`
// adjacent to this file. The short version:
//
//   - `PLANNER_RESPONSE` with `thinking` → synthesised
//     `content_block_start{thinking}` + `thinking_delta` events. The
//     existing `Emitter` translates those into the same
//     `Custom{name:"thinking"}` AG-UI events that Claude produces.
//   - `PLANNER_RESPONSE` with `tool_calls[]` → synthesised
//     `content_block_start{tool_use,id,name}` + `input_json_delta`
//     + `content_block_stop` per call. The Emitter produces the same
//     `ToolCallStart` / `ToolCallArgs` / `ToolCallEnd` AG-UI events as
//     Claude, so the tool-card UI (VIB-138 / VIB-184) renders unchanged.
//   - `PLANNER_RESPONSE` with `content` (no `tool_calls`) → text block
//     events (`content_block_start{text}` + `text_delta` +
//     `content_block_stop`).
//   - `LIST_DIRECTORY` / `VIEW_FILE` / `RUN_COMMAND` / `GREP_SEARCH` /
//     `MCP_TOOL` / `GENERIC` (and unknown MODEL types) → synthesised
//     `user{ content:[{ tool_result, tool_use_id, content }] }` lines.
//     The Emitter produces a `ToolCallResult` AG-UI event for each.
//
// Synthesising one-layer-below the executor adapter (JSONL, not AG-UI)
// means tool-card aggregation, context-usage handling, and the reducer
// rules all stay shared with Claude — structural UI equivalence by
// construction.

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

/** Path inside a `brain/<uuid>/` dir where the transcript lives. */
export const AGY_TRANSCRIPT_REL_PATH = '.system_generated/logs/transcript.jsonl';

/** Cap on tool-result content sent through synthesised `user` lines.
 *  Stays well below the parser's 16 MiB line cap (room for JSON-escape
 *  expansion + the envelope) while preserving enough output for the UI
 *  to render a useful tool card. The UI already supports collapse /
 *  expand for long bodies (VIB-138 / VIB-184). */
export const MAX_TOOL_RESULT_CHARS = 256 * 1024;

/** Default discovery root for agy. Resolvable at module load — caller
 *  may override (env var or test DI). */
export function defaultAgyBrainRoot(): string {
  return `${homeDir()}/.gemini/antigravity-cli/brain`;
}

function homeDir(): string {
  // Bun exposes process.env.HOME on Unix; the wrapper's PoC scope is
  // Linux-only today (per VIB-191 spike doc §1).
  return process.env.HOME ?? process.env.USERPROFILE ?? '/home/coder';
}

/** Shape of a single transcript line. Only fields we read are typed;
 *  unknown fields are tolerated (forwards-compat for agy upgrades). */
export interface AgyTranscriptLine {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  content?: string;
  thinking?: string;
  tool_calls?: unknown[];
}

/** Tool-result types we recognise from the agy transcript. The list is
 *  open-ended — agy may surface new types in future releases (e.g.
 *  `CODE_ACTION`, `SYSTEM_MESSAGE`). We default to "treat as tool
 *  result" for any MODEL line with `content` that isn't
 *  `PLANNER_RESPONSE`, so the UI keeps surfacing them rather than
 *  silently dropping them. */
const KNOWN_TOOL_RESULT_TYPES: ReadonlySet<string> = new Set([
  'LIST_DIRECTORY',
  'VIEW_FILE',
  'RUN_COMMAND',
  'GREP_SEARCH',
  'MCP_TOOL',
  'GENERIC',
]);

/** Per-turn parser state, separate from `ParseState` so the line parser
 *  can carry agy-specific bookkeeping (schema sniff, tool-call FIFO,
 *  monotonic block index, etc.). */
interface AgyParserState {
  /** Set true on first compatible line; if a line is the wrong shape
   *  we set `incompatibleSchema` and stop emitting (graceful degradation
   *  — caller's plain-text fallback path takes over).
   *  NOTE(vib-193-followup-6): a hard schema-version pin (or a
   *  `_schema_version` field handshake with agy upstream) would let us
   *  fast-fail cleanly rather than sniff per-line. */
  schemaCompatible: boolean;
  incompatibleSchema: boolean;
  /** Monotonic content-block index for the synthesised stream. Each
   *  Claude content block (text / thinking / tool_use) gets its own
   *  index; we never reuse one. */
  nextBlockIndex: number;
  /** FIFO of tool-call ids whose result is still pending. agy emits
   *  the call on step N and the result on step N+1 with no id
   *  correlation, so we positionally match the next MODEL/tool-result
   *  line to the oldest pending dispatch. */
  pendingResults: string[];
}

/** Build a stateful `parseLine` closure for one turn. The wrapping
 *  function (rather than a single-shot factory) lets the closure carry
 *  agy-specific bookkeeping that `ParseState` deliberately does NOT
 *  expose (the universal state stays executor-agnostic). */
export function makeAgyLineParser(): (line: string, state: ParseState) => Iterable<Uint8Array> {
  const agyState: AgyParserState = {
    schemaCompatible: false,
    incompatibleSchema: false,
    nextBlockIndex: 0,
    pendingResults: [],
  };
  return function parseAgyLine(line: string, state: ParseState): Iterable<Uint8Array> {
    return parseAgyLineImpl(line, state, agyState);
  };
}

function* parseAgyLineImpl(
  line: string,
  state: ParseState,
  agyState: AgyParserState,
): Iterable<Uint8Array> {
  if (agyState.incompatibleSchema) return;

  let parsed: AgyTranscriptLine;
  try {
    parsed = JSON.parse(line) as AgyTranscriptLine;
  } catch {
    // A non-JSON line in a JSONL file is anomalous. Log-and-skip rather
    // than tear down the whole stream — agy may have written a debug
    // line in a future version. NOTE(vib-193-followup-6) — a strict
    // schema-version pin would catch this earlier.
    return;
  }
  if (parsed === null || typeof parsed !== 'object') return;

  // Schema sniff: every well-formed agy transcript line carries both
  // `type` and `source` strings. If we see something that doesn't look
  // like the documented shape AT ALL, treat as incompatible. We don't
  // want to silently emit garbage to the UI.
  if (!agyState.schemaCompatible) {
    if (typeof parsed.type === 'string' && typeof parsed.source === 'string') {
      agyState.schemaCompatible = true;
    } else {
      agyState.incompatibleSchema = true;
      return;
    }
  }

  // Only MODEL-originated lines carry user-visible content. USER_INPUT
  // (USER_EXPLICIT) and CONVERSATION_HISTORY (SYSTEM) are filtered out —
  // the user's prompt is already echoed by the route layer, and the
  // conversation snapshot has no UI surface.
  if (parsed.source !== 'MODEL') return;

  // Lazy-open the host message on the first MODEL line. The Emitter
  // (agui.ts) needs a `TextMessageStart` before any tool / thinking
  // event can attach (the `ToolCallStart.parentMessageId` and
  // `Custom{thinking}.value.messageId` both reference the host id).
  if (!state.messageStarted) {
    yield messageStartLine(state.messageId);
    state.messageStarted = true;
  }

  if (parsed.type === 'PLANNER_RESPONSE') {
    // Only DONE — a half-planned step has no useful info. A RUNNING
    // PLANNER_RESPONSE is unobserved in live probes; if it ever
    // appears, skip it until DONE arrives.
    if (parsed.status !== 'DONE') return;
    yield* emitPlannerResponse(parsed, state, agyState);
    return;
  }

  // Anything else with content: treat as a tool result. We default-on
  // for unknown MODEL types so a future agy release that introduces
  // (say) `CODE_ACTION` still surfaces in the UI rather than silently
  // dropping. The KNOWN_TOOL_RESULT_TYPES set is documentation —
  // unknown types fall through to the same code path.
  //
  // status: accept DONE or ERROR. A failed tool step (e.g. "Permission
  // denied", "MCP server not available") still produces a meaningful
  // `content` payload the user needs to see — dropping it would
  // collapse the tool card into a silent gap. agy writes status=ERROR
  // for these (observed in the zero-thinking regression fixture).
  void KNOWN_TOOL_RESULT_TYPES;
  if (parsed.status !== 'DONE' && parsed.status !== 'ERROR') return;
  if (typeof parsed.content === 'string' && parsed.content.length > 0) {
    yield* emitToolResult(parsed.content, agyState, state);
  }
}

function* emitPlannerResponse(
  parsed: AgyTranscriptLine,
  state: ParseState,
  agyState: AgyParserState,
): Iterable<Uint8Array> {
  const hasThinking =
    typeof parsed.thinking === 'string' && parsed.thinking.length > 0;
  const toolCalls = Array.isArray(parsed.tool_calls) ? parsed.tool_calls : [];
  const hasContent =
    typeof parsed.content === 'string' && parsed.content.length > 0;

  // Emission order within one step: thinking first (the model thought
  // before producing visible text or a tool decision), then tool/content.
  // Mirrors Claude's content-block ordering inside one assistant message.
  if (hasThinking) {
    const idx = agyState.nextBlockIndex++;
    yield jsonl({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: idx,
        content_block: { type: 'thinking' },
      },
    });
    for (const slice of chunkText(parsed.thinking as string)) {
      if (slice.length === 0) continue;
      yield thinkingDeltaLine(slice, idx);
      state.emittedAny = true;
    }
    yield blockStopLine(idx);
  }

  if (toolCalls.length > 0) {
    const stepIndex =
      typeof parsed.step_index === 'number' ? parsed.step_index : 0;
    for (let i = 0; i < toolCalls.length; i++) {
      const raw = toolCalls[i];
      if (!raw || typeof raw !== 'object') continue;
      const tc = raw as { name?: unknown; args?: unknown };
      const name = typeof tc.name === 'string' ? tc.name : 'unknown';
      const toolCallId = `agy-tc-${stepIndex}-${i}`;
      const argsJson = safeStringify(tc.args);
      const idx = agyState.nextBlockIndex++;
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
      agyState.pendingResults.push(toolCallId);
      state.emittedAny = true;
    }
  }

  if (hasContent && toolCalls.length === 0) {
    const idx = agyState.nextBlockIndex++;
    yield textBlockStartLine(idx);
    // Keep `state.textBlockOpened` in sync so the source's terminal
    // logic doesn't double-close. We close the block here ourselves
    // before the function returns, so this flips back to false below.
    state.textBlockOpened = true;
    for (const slice of chunkText(parsed.content as string)) {
      if (slice.length === 0) continue;
      yield textDeltaLine(slice, idx);
      state.emittedAny = true;
    }
    yield blockStopLine(idx);
    state.textBlockOpened = false;
  }
}

function* emitToolResult(
  content: string,
  agyState: AgyParserState,
  state: ParseState,
): Iterable<Uint8Array> {
  const toolCallId = agyState.pendingResults.shift();
  if (!toolCallId) {
    // Defensive: a result without a pending dispatch. Skip silently —
    // emitting a `ToolCallResult` with an unknown id would just dangle
    // in the UI.
    return;
  }
  const truncated =
    content.length > MAX_TOOL_RESULT_CHARS
      ? content.slice(0, MAX_TOOL_RESULT_CHARS) + '\n\n[…truncated]'
      : content;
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
