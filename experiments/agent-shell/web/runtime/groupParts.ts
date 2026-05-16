// VIB-138 — group consecutive `tool-call` parts within an assistant
// message into "tool sequences" for the two-level fold UI. Operates on
// the ordered `AssistantPart[]` produced by the reducer (TD §6.2 ordered
// parts), preserving source order.
//
// Sequence boundary rule: text/thinking parts split sequences. A run of
// N back-to-back tool calls (with no interleaved text/thinking) becomes
// one group. Singletons stay flat — the renderer skips the outer
// `<ToolSequenceFold>` wrapper for them so the UI is not noised by
// "1 tool calls" bands.
//
// Pure & framework-agnostic: takes the internal `AssistantPart[]` and
// returns a small tagged union the renderer (convertMessage) maps 1:1
// to assistant-ui content parts.

import type { AssistantPart, ToolCallPart } from './types.ts';

export type ToolSequenceCall = {
  toolCallId: string;
  toolCallName: string;
  argsJson: string;
  result?: string;
};

export type GroupedPart =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; thinking: string }
  | { kind: 'tool-call'; call: ToolSequenceCall }
  | { kind: 'tool-sequence'; calls: ToolSequenceCall[] };

function toCall(p: ToolCallPart): ToolSequenceCall {
  return {
    toolCallId: p.toolCallId,
    toolCallName: p.toolCallName,
    argsJson: p.argsJson,
    result: p.result,
  };
}

export function groupAssistantParts(parts: AssistantPart[]): GroupedPart[] {
  const out: GroupedPart[] = [];
  let buffer: ToolCallPart[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    const first = buffer[0];
    if (buffer.length === 1 && first) {
      out.push({ kind: 'tool-call', call: toCall(first) });
    } else {
      out.push({ kind: 'tool-sequence', calls: buffer.map(toCall) });
    }
    buffer = [];
  };

  for (const p of parts) {
    if (p.type === 'tool-call') {
      buffer.push(p);
      continue;
    }
    // text/thinking acts as a sequence boundary.
    flush();
    if (p.type === 'text') out.push({ kind: 'text', text: p.text });
    else out.push({ kind: 'thinking', thinking: p.thinking });
  }
  flush();
  return out;
}
