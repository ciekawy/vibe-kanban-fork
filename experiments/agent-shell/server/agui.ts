// Per-turn AG-UI emitter. Consumes `ParsedLine` values from `parser.ts` and
// produces zero or more AG-UI events per the TD §4 mapping table. The
// emitter owns enough state to bracket open text/tool/thinking blocks so
// downstream consumers (frontend reducer, JSONL log) can rely on Start/End
// pairs and on a single, stable host `messageId` per assistant message.
//
// Two stream-json shapes are supported:
//
// 1. **Partial-message mode** (`--include-partial-messages`, the default
//    for this PoC): claude emits `stream_event` lines mirroring the
//    Anthropic API streaming events (`message_start`, `content_block_{
//    start,delta,stop}`, `message_stop`). The full `assistant` line still
//    arrives at the end of the message; it's deduped against the streamed
//    deltas via the upstream `message.id`.
// 2. **Whole-message mode** (no partial flag): claude emits a single
//    `assistant` line per message with pre-assembled `text`/`thinking`/
//    `tool_use` content blocks. The emitter unrolls those into Start/
//    Content/End triples directly.
//
// Both modes coexist gracefully — `stream_event` + later `assistant` (the
// real-world fixture) is the partial path; `assistant` alone is the whole
// path.
//
// **ID scheme** (TD §3.3 + §6.3): all events that reference a single
// Anthropic assistant message share one host `messageId` equal to the
// upstream `message.id`. This is what makes:
//   - `ToolCallStart.parentMessageId` resolvable to a real assistant message
//   - `Custom { name: "thinking", value: { messageId } }` attach to that
//     same message
//   - Multiple text content blocks within one assistant message visible as
//     one continuous text bubble (per TD §6.3 reducer rules).

import type { ParsedLine } from './parser.ts';
import type { AgUiEvent } from '../shared/agui-types.ts';
import { deriveContextUsage } from './context-usage.ts';

export type EmitSink = (ev: AgUiEvent) => void;

interface OpenToolBlock {
  toolCallId: string;
}

interface OpenAssistantMessage {
  // Upstream `message.id` from the Anthropic stream. Doubles as the AG-UI
  // host `messageId` for text + thinking, and the `parentMessageId` for
  // tool calls inside the message.
  hostId: string;
  // Whether we've already emitted `TextMessageStart` for this host. The
  // host opens lazily on the FIRST content block of ANY kind (text,
  // thinking, or tool_use) so that `ToolCallStart.parentMessageId` and
  // `Custom { name: "thinking" }.value.messageId` always point at an
  // already-emitted assistant message — TD §6.3 reducer contract. A
  // tool-only or thinking-only assistant message therefore still gets a
  // bracketing `TextMessageStart` / `TextMessageEnd` pair (the
  // `TextMessageContent` count may be zero).
  hostOpened: boolean;
  // Indexes of `content_block_start text` blocks currently open. Used as
  // an open-block counter — text events all use the host id, not
  // per-block ids.
  openTextIndexes: Set<number>;
  // Indexed tool blocks; tool calls close per-block (each tool emits its
  // own `ToolCallEnd` on `content_block_stop`).
  openToolBlocks: Map<number, OpenToolBlock>;
}

export interface EmitterOptions {
  threadId: string;
  runId: string;
  sink: EmitSink;
  // VIB-149 — context window for the model this turn is running against.
  // The emitter uses this as the gauge denominator when forwarding usage
  // blobs from claude `message_start` / `result` lines. Routes layer
  // resolves the model→window mapping (see `context-usage.ts`).
  modelContextWindow: number;
}

export class Emitter {
  private runId: string;
  private sink: EmitSink;
  private modelContextWindow: number;
  private current: OpenAssistantMessage | undefined;
  // True once `RunFinished` or `RunError` has been emitted; further
  // emissions are ignored to avoid double-finalisation when both a `result`
  // line AND a non-zero exit / cancel land for the same turn.
  private finalised = false;

  constructor(opts: EmitterOptions) {
    // `threadId` is captured by the route layer for the `RunStarted` event;
    // the per-line state machine doesn't need it after construction.
    void opts.threadId;
    this.runId = opts.runId;
    this.sink = opts.sink;
    this.modelContextWindow = opts.modelContextWindow;
  }

  emit(line: ParsedLine): void {
    if (this.finalised) return;
    const widened = line as Record<string, unknown>;
    switch (line.type) {
      case 'system':
        // VIB-100 observed `claude 2.1.112` emits `system { subtype:"status" }`
        // lines that aren't in TD §4. We log them via the routes layer but
        // emit nothing here — `system { subtype:"init" }` and friends are
        // metadata, not user-visible events.
        return;
      case 'rate_limit_event':
        // v0.1: log-only.
        return;
      case 'stream_event':
        this.handleStreamEvent(widened);
        return;
      case 'assistant':
        this.handleAssistantLine(widened);
        return;
      case 'user':
        this.handleUserLine(widened);
        return;
      case 'result':
        this.handleResult(widened);
        return;
      default:
        // Unknown line type: log-only at the routes layer; no AG-UI emission.
        return;
    }
  }

  cancel(): void {
    if (this.finalised) return;
    this.closeAllOpenBlocks();
    this.send({
      type: 'Custom',
      name: 'run_cancelled',
      value: { runId: this.runId },
    });
    this.send({
      type: 'RunFinished',
      runId: this.runId,
      outcome: { type: 'cancelled' },
    });
    this.finalised = true;
  }

  fail(message: string, code?: string): void {
    if (this.finalised) return;
    this.closeAllOpenBlocks();
    this.send({ type: 'RunError', message, code });
    this.finalised = true;
  }

  isFinalised(): boolean {
    return this.finalised;
  }

  // ────────────────────────────────────────────────────────────────────
  // stream_event mode

  private handleStreamEvent(line: Record<string, unknown>): void {
    const ev = line.event as Record<string, unknown> | undefined;
    if (!ev || typeof ev.type !== 'string') return;
    switch (ev.type) {
      case 'message_start': {
        const msg = ev.message as
          | { id?: unknown; usage?: unknown }
          | undefined;
        const id = msg && typeof msg.id === 'string' ? msg.id : undefined;
        if (!id) return;
        // If we're tracking a different message (the previous one never got
        // a `message_stop`), close it out defensively before switching.
        if (this.current && this.current.hostId !== id) {
          this.closeAllOpenBlocks();
        }
        this.current = {
          hostId: id,
          hostOpened: false,
          openTextIndexes: new Set(),
          openToolBlocks: new Map(),
        };
        // VIB-149 — Claude emits a partial `usage` blob on `message_start`
        // (input + cache_read tokens are known up-front; output_tokens=0
        // and gets a final value on `result`). Forward early so the gauge
        // can show "input budget burned" before the response streams.
        this.emitContextUsage(msg?.usage);
        return;
      }
      case 'content_block_start': {
        const idx = numericIndex(ev);
        const block = ev.content_block as Record<string, unknown> | undefined;
        if (idx === undefined || !block || typeof block.type !== 'string') return;
        if (!this.current) return;
        // Open the host on the FIRST relevant block of any kind so tool /
        // thinking events have a parent assistant message to attach to
        // (TD §6.3 reducer contract).
        if (
          (block.type === 'text' ||
            block.type === 'tool_use' ||
            block.type === 'thinking') &&
          !this.current.hostOpened
        ) {
          this.openHost();
        }
        if (block.type === 'text') {
          this.current.openTextIndexes.add(idx);
        } else if (block.type === 'tool_use') {
          const toolCallId =
            typeof block.id === 'string'
              ? block.id
              : `${this.current.hostId}:tool:${idx}`;
          const toolCallName =
            typeof block.name === 'string' ? block.name : 'unknown';
          this.current.openToolBlocks.set(idx, { toolCallId });
          this.send({
            type: 'ToolCallStart',
            toolCallId,
            toolCallName,
            parentMessageId: this.current.hostId,
          });
        }
        // `thinking` blocks have no Start event; they ride on `Custom`
        // events keyed by `messageId === hostId`.
        return;
      }
      case 'content_block_delta': {
        const idx = numericIndex(ev);
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (idx === undefined || !delta || typeof delta.type !== 'string') return;
        if (!this.current) return;
        if (delta.type === 'text_delta' && this.current.openTextIndexes.has(idx)) {
          const text = typeof delta.text === 'string' ? delta.text : '';
          if (text.length > 0) {
            this.send({
              type: 'TextMessageContent',
              messageId: this.current.hostId,
              delta: text,
            });
          }
        } else if (delta.type === 'input_json_delta') {
          const tool = this.current.openToolBlocks.get(idx);
          if (!tool) return;
          const partial =
            typeof delta.partial_json === 'string' ? delta.partial_json : '';
          if (partial.length > 0) {
            this.send({
              type: 'ToolCallArgs',
              toolCallId: tool.toolCallId,
              delta: partial,
            });
          }
        } else if (delta.type === 'thinking_delta') {
          const thinking =
            typeof delta.thinking === 'string' ? delta.thinking : '';
          if (thinking.length > 0) {
            this.send({
              type: 'Custom',
              name: 'thinking',
              value: { messageId: this.current.hostId, delta: thinking },
            });
          }
        }
        return;
      }
      case 'content_block_stop': {
        const idx = numericIndex(ev);
        if (idx === undefined || !this.current) return;
        // Tool blocks close per-index (each tool gets its own ToolCallEnd).
        const tool = this.current.openToolBlocks.get(idx);
        if (tool) {
          this.send({ type: 'ToolCallEnd', toolCallId: tool.toolCallId });
          this.current.openToolBlocks.delete(idx);
          return;
        }
        // Text blocks share the host message; we don't emit TextMessageEnd
        // until message_stop, so a host with multiple text blocks shows
        // up as ONE assistant message on the wire.
        this.current.openTextIndexes.delete(idx);
        return;
      }
      case 'message_stop': {
        if (!this.current) return;
        // Force-close anything the CLI left open.
        for (const tool of this.current.openToolBlocks.values()) {
          this.send({ type: 'ToolCallEnd', toolCallId: tool.toolCallId });
        }
        this.current.openToolBlocks.clear();
        if (this.current.hostOpened) {
          this.send({
            type: 'TextMessageEnd',
            messageId: this.current.hostId,
          });
          this.current.hostOpened = false;
        }
        this.current.openTextIndexes.clear();
        return;
      }
      default:
        return;
    }
  }

  // ────────────────────────────────────────────────────────────────────
  // Whole-message mode

  private handleAssistantLine(line: Record<string, unknown>): void {
    const msg = line.message as Record<string, unknown> | undefined;
    if (!msg) return;
    const hostId =
      typeof (msg as { id?: unknown }).id === 'string'
        ? (msg as { id: string }).id
        : `synthetic-${Date.now()}`;

    // Dedup vs partial mode: if a `stream_event message_start` already seeded
    // this id, the deltas have already produced (or are mid-producing) the
    // events; treat the full line as a redundant terminator. Close out any
    // remaining open blocks here so we don't depend on a trailing
    // `message_stop` event arriving later.
    if (this.current && this.current.hostId === hostId) {
      this.closeAllOpenBlocks();
      return;
    }

    // Whole-message mode: walk `message.content` in **source order** so a
    // payload like `[text("A"), tool_use(...), text("B")]` produces events
    // in the same order — interleaved text/tool ordering is a render-layer
    // signal and must not be reshuffled into text-then-tool buckets. The
    // host opens lazily on the first relevant block (text / tool_use /
    // thinking) so a tool-only or thinking-only message still gets a
    // `TextMessageStart` so the reducer has something to attach to.
    const blocks = Array.isArray((msg as { content?: unknown }).content)
      ? ((msg as { content: unknown[] }).content as Array<Record<string, unknown>>)
      : [];

    let hostOpened = false;
    const openHost = (): void => {
      if (hostOpened) return;
      hostOpened = true;
      this.send({
        type: 'TextMessageStart',
        messageId: hostId,
        role: 'assistant',
      });
    };

    let idx = 0;
    for (const b of blocks) {
      const t = typeof b.type === 'string' ? b.type : '';
      if (t === 'text') {
        openHost();
        const text = typeof b.text === 'string' ? b.text : '';
        if (text.length > 0) {
          this.send({
            type: 'TextMessageContent',
            messageId: hostId,
            delta: text,
          });
        }
      } else if (t === 'thinking') {
        openHost();
        const thinking = typeof b.thinking === 'string' ? b.thinking : '';
        if (thinking.length > 0) {
          this.send({
            type: 'Custom',
            name: 'thinking',
            value: { messageId: hostId, delta: thinking },
          });
        }
      } else if (t === 'tool_use') {
        openHost();
        const toolCallId =
          typeof b.id === 'string' ? b.id : `${hostId}:tool:${idx}`;
        const toolCallName = typeof b.name === 'string' ? b.name : 'unknown';
        const argsJson = safeStringify(b.input);
        this.send({
          type: 'ToolCallStart',
          toolCallId,
          toolCallName,
          parentMessageId: hostId,
        });
        if (argsJson.length > 0) {
          this.send({
            type: 'ToolCallArgs',
            toolCallId,
            delta: argsJson,
          });
        }
        this.send({ type: 'ToolCallEnd', toolCallId });
      }
      idx += 1;
    }
    if (hostOpened) {
      this.send({ type: 'TextMessageEnd', messageId: hostId });
    }
    // No `current` is set — whole-message path is fully self-contained, and
    // there's no follow-up partial deltas to dedup against in this mode.
    this.current = undefined;
  }

  // ────────────────────────────────────────────────────────────────────
  // `user` line — claude echoes tool_result blocks back as a synthetic
  // user message; surface them as `ToolCallResult` keyed by tool_use_id.

  private handleUserLine(line: Record<string, unknown>): void {
    const msg = line.message as Record<string, unknown> | undefined;
    const blocks = Array.isArray(msg?.content)
      ? (msg.content as Array<Record<string, unknown>>)
      : [];
    for (const b of blocks) {
      if (b.type !== 'tool_result') continue;
      const toolCallId =
        typeof b.tool_use_id === 'string' ? b.tool_use_id : undefined;
      if (!toolCallId) continue;
      this.send({
        type: 'ToolCallResult',
        toolCallId,
        content: coerceToolResultContent(b.content),
        role: 'tool',
      });
    }
  }

  // ────────────────────────────────────────────────────────────────────
  // `result` line — terminal for the turn.

  private handleResult(line: Record<string, unknown>): void {
    this.closeAllOpenBlocks();
    // VIB-149 — `result` line carries final per-turn usage (output_tokens
    // settled, cache_creation_input_tokens populated). Forward BEFORE the
    // terminal event so the gauge updates while the bubble is still
    // running, not after the run finalises.
    this.emitContextUsage(line.usage);
    const subtype = typeof line.subtype === 'string' ? line.subtype : '';
    const isErrorFlag = line.is_error === true;
    const isError = isErrorFlag || (subtype !== '' && subtype !== 'success');
    if (isError) {
      const result = typeof line.result === 'string' ? line.result : '';
      const message =
        result.length > 0 ? result : `claude_${subtype || 'unknown_error'}`;
      this.send({ type: 'RunError', message, code: subtype || undefined });
    } else {
      this.send({
        type: 'RunFinished',
        runId: this.runId,
        outcome: { type: 'success' },
      });
    }
    this.finalised = true;
  }

  // VIB-149 — Best-effort: derive a ContextUsageInfo from a raw Claude
  // `usage` blob and emit a `Custom { name: 'context_usage' }` event.
  // Silently no-ops when the blob is missing every recognised field
  // (handles fixtures and CLI versions that don't surface usage yet).
  private emitContextUsage(rawUsage: unknown): void {
    const info = deriveContextUsage(rawUsage, this.modelContextWindow);
    if (!info) return;
    this.send({
      type: 'Custom',
      name: 'context_usage',
      value: info,
    });
  }

  // ────────────────────────────────────────────────────────────────────
  // Helpers.

  private closeAllOpenBlocks(): void {
    if (!this.current) return;
    for (const tool of this.current.openToolBlocks.values()) {
      this.send({ type: 'ToolCallEnd', toolCallId: tool.toolCallId });
    }
    this.current.openToolBlocks.clear();
    if (this.current.hostOpened) {
      this.send({
        type: 'TextMessageEnd',
        messageId: this.current.hostId,
      });
      this.current.hostOpened = false;
    }
    this.current.openTextIndexes.clear();
  }

  private openHost(): void {
    if (!this.current || this.current.hostOpened) return;
    this.current.hostOpened = true;
    this.send({
      type: 'TextMessageStart',
      messageId: this.current.hostId,
      role: 'assistant',
    });
  }

  private send(ev: AgUiEvent): void {
    this.sink(ev);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Module-level helpers.

function numericIndex(ev: Record<string, unknown>): number | undefined {
  return typeof ev.index === 'number' && Number.isFinite(ev.index)
    ? ev.index
    : undefined;
}

function coerceToolResultContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    // claude tool_result content is sometimes a list of `{type:"text",text}`
    // blocks. Concatenate text parts; fall back to JSON for non-text blocks.
    return content
      .map((part) => {
        if (
          part &&
          typeof part === 'object' &&
          (part as Record<string, unknown>).type === 'text' &&
          typeof (part as { text?: unknown }).text === 'string'
        ) {
          return (part as { text: string }).text;
        }
        return safeStringify(part);
      })
      .join('');
  }
  return safeStringify(content);
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v ?? null);
  } catch {
    return '""';
  }
}
