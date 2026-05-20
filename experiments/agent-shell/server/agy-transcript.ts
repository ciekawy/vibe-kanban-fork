// VIB-193 — agy-specific transcript-tail strategy.
//
// agy 1.0.0 writes a JSONL file at
// `~/.gemini/antigravity-cli/brain/<conversation-uuid>/.system_generated/
// logs/transcript.jsonl` for its own internal logging. Each step is one
// JSON line carrying:
//
//   { step_index, source, type, status, created_at,
//     content?, thinking?, tool_calls? }
//
// Live probe — see `.holicode/specs/agent-shell/
// spike-eventsource-abstraction.md` §2.2 — confirms:
//   - `.system_generated` has a LEADING DOT (the issue body said
//     `system_generated`; live probe corrected this).
//   - The first line is always `USER_INPUT` with the prompt we already
//     sent; we skip it.
//   - Per-step `thinking` + `content` arrive on `PLANNER_RESPONSE` lines
//     with `source:"MODEL"` and `status:"DONE"`. Each line is atomic.
//   - `step_index` may have gaps (tool sub-steps not surfaced as their
//     own transcript line) — we MUST use append-order, not the index.

import {
  chunkText,
  messageStartLine,
  textBlockStartLine,
  textDeltaLine,
  thinkingDeltaLine,
  type ParseState,
} from './event-sources.ts';

/** Path inside a `brain/<uuid>/` dir where the transcript lives. */
export const AGY_TRANSCRIPT_REL_PATH = '.system_generated/logs/transcript.jsonl';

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

/** Per-turn parser state, separate from `ParseState` so the line parser
 *  can carry agy-specific bookkeeping (last step seen, schema sniff
 *  outcome, etc.). */
interface AgyParserState {
  /** Set true on first compatible line; if a line is the wrong shape
   *  we set `incompatibleSchema` and stop emitting (graceful degradation
   *  — caller's plain-text fallback path takes over).
   *  NOTE(vib-193-followup-6): a hard schema-version pin (or a
   *  `_schema_version` field handshake with agy upstream) would let us
   *  fast-fail cleanly rather than sniff per-line. */
  schemaCompatible: boolean;
  incompatibleSchema: boolean;
}

/** Build a stateful `parseLine` closure for one turn. The wrapping
 *  function (rather than a single-shot factory) lets the closure carry
 *  agy-specific bookkeeping that `ParseState` deliberately does NOT
 *  expose (the universal state stays executor-agnostic). */
export function makeAgyLineParser(): (line: string, state: ParseState) => Iterable<Uint8Array> {
  const agyState: AgyParserState = {
    schemaCompatible: false,
    incompatibleSchema: false,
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

  // Schema sniff: the first line ought to be USER_INPUT with the prompt
  // we sent. If we see something that doesn't look like the documented
  // shape AT ALL (no `type`, no `source`), treat as incompatible. We
  // don't want to silently emit garbage to the UI.
  if (!agyState.schemaCompatible) {
    if (typeof parsed.type === 'string' && typeof parsed.source === 'string') {
      agyState.schemaCompatible = true;
    } else {
      agyState.incompatibleSchema = true;
      return;
    }
  }

  // Only MODEL-originated lines carry user-visible content / thinking.
  if (parsed.source !== 'MODEL') return;
  // Skip tool-related types for this PoC. The transcript may carry
  // GENERIC, LIST_DIRECTORY, RUN_COMMAND, MCP_TOOL, VIEW_FILE,
  // GREP_SEARCH, CODE_ACTION, SYSTEM_MESSAGE alongside PLANNER_RESPONSE.
  // Tool surfacing is intentionally out of scope here.
  //
  // NOTE(vib-193-followup-5): when the UI's tool-call surface is ready,
  // map RUN_COMMAND / MCP_TOOL / VIEW_FILE / LIST_DIRECTORY etc. into
  // `ToolCallStart` / `ToolCallArgs` / `ToolCallEnd`. The `tool_calls`
  // array on a PLANNER_RESPONSE line carries the dispatched call's
  // shape and is the cleanest extraction surface.
  //
  // NOTE(vib-193-followup-9): `step_index` gaps are a hint that a
  // tool sub-step ran without producing a transcript line of its own —
  // a future iteration may want to surface a placeholder
  // `ToolCallStart` even for those, so the UI shows activity during
  // long background tasks (`status:"RUNNING"` lines on RUN_COMMAND).
  if (parsed.type !== 'PLANNER_RESPONSE') return;
  // Only DONE — a RUNNING PLANNER_RESPONSE is unobserved in live
  // probes; if it ever appears, skip it until DONE arrives.
  if (parsed.status !== 'DONE') return;

  const hasThinking = typeof parsed.thinking === 'string' && parsed.thinking.length > 0;
  const hasContent = typeof parsed.content === 'string' && parsed.content.length > 0;
  // Tool-dispatch-only steps (PLANNER_RESPONSE with tool_calls but no
  // thinking/content text) produce no visible output today. Skip the
  // line entirely so the host message stays unopened — otherwise we'd
  // emit message_start with no following delta, leaving emittedAny
  // pointing at an "empty" message that synthesiseStream then
  // double-emits via fallback. NOTE(vib-193-followup-5) is the proper
  // tool-call surfacing follow-up.
  if (!hasThinking && !hasContent) return;

  // Lazy-open the host message on the first delta-producing line of the
  // turn. The emitter (agui.ts) needs a `TextMessageStart` before any
  // thinking delta can attach (the `Custom{thinking}` event references
  // the host messageId via `value.messageId`).
  if (!state.messageStarted) {
    yield messageStartLine(state.messageId);
    state.messageStarted = true;
  }

  // Thinking first (the model thought before producing visible text;
  // emitting thinking first keeps the UI ordering intuitive).
  // NOTE(vib-193-followup-1): step-level chunks are a coarse
  // approximation of true per-token streaming. When agy exposes an
  // SSE feed or a file-token-stream (the way Gemini's HTTPS API does
  // via VIB-192), swap chunkText() output for actual token deltas.
  if (hasThinking) {
    for (const slice of chunkText(parsed.thinking!)) {
      if (slice.length === 0) continue;
      yield thinkingDeltaLine(slice);
      state.emittedAny = true;
    }
  }

  if (hasContent) {
    if (!state.textBlockOpened) {
      yield textBlockStartLine(0);
      state.textBlockOpened = true;
    }
    for (const slice of chunkText(parsed.content!)) {
      if (slice.length === 0) continue;
      yield textDeltaLine(slice);
      state.emittedAny = true;
    }
  }
}
