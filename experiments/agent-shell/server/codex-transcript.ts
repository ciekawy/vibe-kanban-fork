// VIB-195 — OpenAI Codex CLI (`codex`) executor adapter — line parser.
//
// Codex emits structured JSONL on stdout when invoked as
// `codex exec --json`. Each line is one of:
//
//   - `{type:"thread.started", thread_id}`
//   - `{type:"turn.started"}`
//   - `{type:"item.started", item:{id, type, ...}}` (only for items with a
//     dispatch/completion split — `command_execution`, `file_change`)
//   - `{type:"item.completed", item:{id, type, ...}}` (every item;
//     `agent_message` items only ever arrive as `item.completed`)
//   - `{type:"turn.completed", usage:{...}}`
//
// This parser mirrors `agy-transcript.ts` — it produces Claude-shaped
// `stream_event` / `user` / `result` JSONL lines that flow through the
// existing `parser.parseLine` → `Emitter` pipeline. The seam is one layer
// below the executor adapter, so tool-card aggregation, context-usage
// handling, and reducer rules all stay shared with Claude.
//
// Full event mapping is documented in `codex-transcript-MAPPING.md`
// adjacent to this file.

import {
  blockStopLine,
  chunkText,
  jsonl,
  messageStartLine,
  messageStopLine,
  textBlockStartLine,
  textDeltaLine,
  type ParseState,
} from "./event-sources.ts";

/** Cap on tool-result content surfaced via synthesised `user` lines.
 *  Stays well below the parser's 16 MiB line cap (room for JSON-escape
 *  expansion + envelope) while preserving enough output for the UI to
 *  render a useful tool card. Matches the agy adapter's cap so behaviour
 *  is consistent across executors. */
export const MAX_TOOL_RESULT_CHARS = 256 * 1024;

/** Codex item types we recognise at parse time. The list is open-ended —
 *  codex 0.130.0 surfaces three (`agent_message`, `command_execution`,
 *  `file_change`); we tolerate unknown future types by treating any
 *  unknown `item.completed` with `aggregated_output`/`content`/`output`
 *  string as a tool result (default-on so a future codex release that
 *  introduces e.g. `web_search` still surfaces in the UI rather than
 *  silently dropping). */
const KNOWN_ITEM_TYPES: ReadonlySet<string> = new Set([
  "agent_message",
  "command_execution",
  "file_change",
]);

interface CodexItem {
  id?: string;
  type?: string;
  // agent_message
  text?: string;
  // command_execution
  command?: string;
  aggregated_output?: string;
  exit_code?: number | null;
  status?: string;
  // file_change
  changes?: unknown;
  // Open-ended: tolerate unknown future fields.
  [k: string]: unknown;
}

interface CodexEnvelope {
  type?: string;
  thread_id?: string;
  item?: CodexItem;
  usage?: unknown;
  // Open-ended.
  [k: string]: unknown;
}

interface CodexParserState {
  /** True once we've seen a well-formed line — the parser stops sniffing
   *  the schema after that. If a malformed line arrives BEFORE we've
   *  seen anything compatible, we flip `incompatibleSchema` and stop
   *  emitting (graceful degradation — caller falls back to plain-text
   *  synth on the buffered stderr/stdout tail). */
  schemaCompatible: boolean;
  incompatibleSchema: boolean;
  /** Monotonic content-block index for the synthesised stream. Each
   *  Claude content block (text / tool_use) gets its own index; never
   *  reuse. */
  nextBlockIndex: number;
  /** Set of `item.id`s for which we've already emitted the tool_use
   *  dispatch (via `item.started`). On `item.completed` we emit the
   *  matching `tool_result` and drop the id. Defensive: if a result
   *  arrives without a prior dispatch, we synthesise BOTH together. */
  dispatchedTools: Set<string>;
}

/** Build a stateful `parseLine` closure for one Codex turn. The factory
 *  wraps `parseCodexLineImpl` with the per-turn `CodexParserState`. */
export function makeCodexLineParser(): (
  line: string,
  state: ParseState,
) => Iterable<Uint8Array> {
  const codexState: CodexParserState = {
    schemaCompatible: false,
    incompatibleSchema: false,
    nextBlockIndex: 0,
    dispatchedTools: new Set<string>(),
  };
  return function parseCodexLine(
    line: string,
    state: ParseState,
  ): Iterable<Uint8Array> {
    return parseCodexLineImpl(line, state, codexState);
  };
}

function* parseCodexLineImpl(
  line: string,
  state: ParseState,
  codexState: CodexParserState,
): Iterable<Uint8Array> {
  if (codexState.incompatibleSchema) return;

  let parsed: CodexEnvelope;
  try {
    parsed = JSON.parse(line) as CodexEnvelope;
  } catch {
    // A non-JSON line in the JSONL stream is anomalous. Log-and-skip
    // rather than tear down — codex MAY emit a debug line in a future
    // version. (Same defensive policy as the agy parser.)
    return;
  }
  if (parsed === null || typeof parsed !== "object") return;

  // Schema sniff: every well-formed codex event line carries a `type`
  // string. If we see something that doesn't look like the documented
  // shape, treat as incompatible — don't silently emit garbage to the UI.
  if (!codexState.schemaCompatible) {
    if (typeof parsed.type === "string") {
      codexState.schemaCompatible = true;
    } else {
      codexState.incompatibleSchema = true;
      return;
    }
  }

  switch (parsed.type) {
    case "thread.started":
    case "turn.started":
      // No UI surface — Codex's "thread" / "turn" framing is internal.
      // The Claude executor opens the host message lazily on the first
      // content event; we mirror that policy here so the host id only
      // lands when there's actual visible content.
      return;

    case "item.started": {
      const item = parsed.item;
      if (!item || typeof item !== "object") return;
      yield* emitItemStarted(item, state, codexState);
      return;
    }

    case "item.completed": {
      const item = parsed.item;
      if (!item || typeof item !== "object") return;
      yield* emitItemCompleted(item, state, codexState);
      return;
    }

    case "turn.completed":
      // Terminal close is emitted by the host adapter (synthesiseStream)
      // — it knows the exit code and whether to emit `result/success`
      // vs `result/error`. We just close any open blocks so the
      // Emitter's reducer reaches a consistent final state. The
      // adapter's `synthesiseStream` is the single emitter of
      // `result/*` lines.
      return;

    default:
      // Unknown envelope type — likely a future codex addition (e.g.
      // `metric`, `notice`). Log via stderr would be noisy in tests;
      // silent-skip is fine because the line is preserved in the
      // session JSONL `raw` log anyway.
      return;
  }
}

function* emitItemStarted(
  item: CodexItem,
  state: ParseState,
  codexState: CodexParserState,
): Iterable<Uint8Array> {
  const id = typeof item.id === "string" ? item.id : null;
  const itemType = typeof item.type === "string" ? item.type : "";
  if (id === null) return;

  // Lazy-open the host message on the first emission of the turn.
  if (!state.messageStarted) {
    yield messageStartLine(state.messageId);
    state.messageStarted = true;
  }

  if (itemType === "command_execution") {
    const command = typeof item.command === "string" ? item.command : "";
    yield* emitToolDispatch(id, "shell", { command }, codexState);
    state.emittedAny = true;
    return;
  }

  if (itemType === "file_change") {
    const changes = item.changes ?? null;
    yield* emitToolDispatch(id, "apply_patch", { changes }, codexState);
    state.emittedAny = true;
    return;
  }

  // Unknown started item — synthesise a generic tool dispatch so the
  // UI surfaces SOMETHING while the work runs. Use the item type as
  // the tool name, falling back to "unknown".
  const fallbackName = itemType.length > 0 ? itemType : "unknown";
  // Strip internal fields, keep the rest as args. We deliberately
  // include everything else so a future codex release that adds
  // `item.started.url` (web_search) etc. still renders in the card.
  const args = { ...item } as Record<string, unknown>;
  delete args.id;
  delete args.type;
  delete args.status;
  yield* emitToolDispatch(id, fallbackName, args, codexState);
  state.emittedAny = true;
}

function* emitItemCompleted(
  item: CodexItem,
  state: ParseState,
  codexState: CodexParserState,
): Iterable<Uint8Array> {
  const id = typeof item.id === "string" ? item.id : null;
  const itemType = typeof item.type === "string" ? item.type : "";

  // Lazy-open the host message on the first emission of the turn.
  if (!state.messageStarted) {
    yield messageStartLine(state.messageId);
    state.messageStarted = true;
  }

  if (itemType === "agent_message") {
    const text = typeof item.text === "string" ? item.text : "";
    if (text.length === 0) return;
    const idx = codexState.nextBlockIndex++;
    yield textBlockStartLine(idx);
    for (const slice of chunkText(text)) {
      if (slice.length === 0) continue;
      yield textDeltaLine(slice, idx);
      state.emittedAny = true;
    }
    yield blockStopLine(idx);
    return;
  }

  // Tool result paths. We emit a `user` line carrying the tool_result
  // block. The id used is the item's own id (codex's explicit
  // dispatch↔result correlation).
  if (id === null) return;

  if (itemType === "command_execution") {
    // Defensive: if we never saw the matching item.started, synthesise
    // the dispatch now so the result has a parent.
    if (!codexState.dispatchedTools.has(id)) {
      const command = typeof item.command === "string" ? item.command : "";
      yield* emitToolDispatch(id, "shell", { command }, codexState);
    }
    const out =
      typeof item.aggregated_output === "string" ? item.aggregated_output : "";
    const exit = item.exit_code;
    const status = typeof item.status === "string" ? item.status : "";
    yield* emitToolResult(id, formatCommandResult(out, exit, status), state);
    return;
  }

  if (itemType === "file_change") {
    if (!codexState.dispatchedTools.has(id)) {
      yield* emitToolDispatch(
        id,
        "apply_patch",
        { changes: item.changes ?? null },
        codexState,
      );
    }
    const status = typeof item.status === "string" ? item.status : "completed";
    yield* emitToolResult(
      id,
      formatFileChangeResult(item.changes, status),
      state,
    );
    return;
  }

  // Unknown completed item with a body — surface as a tool result so
  // the UI doesn't silently swallow it. Prefer `aggregated_output`,
  // then `output`, then JSON-stringify the whole item minus envelope
  // fields. Default-on for forward compatibility (matches agy's
  // KNOWN_TOOL_RESULT_TYPES policy).
  void KNOWN_ITEM_TYPES;
  if (!codexState.dispatchedTools.has(id)) {
    const fallbackName = itemType.length > 0 ? itemType : "unknown";
    const args = { ...item } as Record<string, unknown>;
    delete args.id;
    delete args.type;
    delete args.status;
    yield* emitToolDispatch(id, fallbackName, args, codexState);
  }
  const body =
    typeof item.aggregated_output === "string"
      ? item.aggregated_output
      : typeof (item as { output?: unknown }).output === "string"
        ? (item as { output: string }).output
        : safeStringify(item);
  yield* emitToolResult(id, body, state);
}

function* emitToolDispatch(
  toolCallId: string,
  name: string,
  args: unknown,
  codexState: CodexParserState,
): Iterable<Uint8Array> {
  const idx = codexState.nextBlockIndex++;
  yield jsonl({
    type: "stream_event",
    event: {
      type: "content_block_start",
      index: idx,
      content_block: { type: "tool_use", id: toolCallId, name },
    },
  });
  const argsJson = safeStringify(args);
  if (argsJson.length > 0) {
    yield jsonl({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: idx,
        delta: { type: "input_json_delta", partial_json: argsJson },
      },
    });
  }
  yield blockStopLine(idx);
  codexState.dispatchedTools.add(toolCallId);
}

function* emitToolResult(
  toolCallId: string,
  content: string,
  state: ParseState,
): Iterable<Uint8Array> {
  const truncated =
    content.length > MAX_TOOL_RESULT_CHARS
      ? content.slice(0, MAX_TOOL_RESULT_CHARS) + "\n\n[…truncated]"
      : content;
  yield jsonl({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: toolCallId,
          content: truncated,
        },
      ],
    },
  });
  state.emittedAny = true;
}

function formatCommandResult(
  output: string,
  exitCode: number | null | undefined,
  status: string,
): string {
  // When exit_code is missing or zero AND status is "completed", surface
  // raw output — same UX as a Claude tool_result block.
  if (
    (exitCode === undefined || exitCode === null || exitCode === 0) &&
    status !== "failed"
  ) {
    return output;
  }
  // Non-zero / failed — prefix a clear marker so the UI's tool card
  // signals failure without needing a separate field.
  const codeLabel =
    exitCode === undefined || exitCode === null ? "?" : String(exitCode);
  return `[exit code: ${codeLabel}; status: ${status || "unknown"}]\n${output}`;
}

function formatFileChangeResult(changes: unknown, status: string): string {
  // Render the change list verbatim — the UI tool card can format the
  // JSON or fold it. Keep it small: just the changes array + status.
  return safeStringify({ status, changes: changes ?? null });
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v ?? null);
  } catch {
    return '""';
  }
}

// Re-export the messageStop helper so spawn-codex.ts can close the host
// message cleanly on terminal exit without re-importing event-sources.
export { messageStopLine };
