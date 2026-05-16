// VIB-184 — cross-message tool-burst merging.
//
// Real Claude agentic flows emit a fresh `message.id` after each
// tool_result, so consecutive tool calls land in SEPARATE assistant
// ThreadMessages even when the user perceives them as one turn. The
// VIB-138 grouping (`groupAssistantParts`) only folds tool calls
// within a single ThreadMessage, so multi-tool agentic sequences
// appear as a stack of single-tool large cards on the UI.
//
// This helper merges adjacent assistant messages where the trailing
// message contains ONLY tool-call parts (no text / thinking) into
// the prior assistant message. The merged parts array preserves
// source order, so the downstream `groupAssistantParts` then sees
// the full burst and emits a single `tool-sequence` group.
//
// Boundary rules:
//   • A user message between two assistant messages does NOT block
//     the merge — Claude's `user` lines that carry tool_result
//     content blocks never produce a user ThreadMessage (the
//     emitter routes those to `ToolCallResult` events that attach
//     to the existing tool-call part). So a `user` ThreadMessage
//     in the list represents a real user-typed prompt; merging
//     across it would distort the conversation history.
//   • An assistant message with any text or thinking part STARTS
//     a new turn from the user's perspective — never merge it
//     INTO a prior message. It CAN absorb subsequent tool-only
//     messages (the model "speaks then acts" pattern).
//   • The merged message keeps the FIRST message's id (preserves
//     assistant-ui's per-message diff) and the LAST message's
//     status (the trailing tool message has the freshest run
//     state — `running` while streaming, `complete` / `incomplete`
//     after the terminal event lands).
//
// Pure & deterministic: input `ThreadMessage[]` stays untouched
// (immutable copy). Pass the result straight to
// `useExternalStoreRuntime`'s `messages` prop.

import type {
  AssistantMessage,
  AssistantPart,
  ThreadMessage,
} from "./types.ts";

// An assistant message is "tool-only" when every part is a tool-call.
// Empty messages (parts.length === 0) are NOT tool-only — they're a
// no-content placeholder (e.g. a streaming message that hasn't emitted
// any block yet) and merging them would silently drop their identity.
function isToolOnly(msg: AssistantMessage): boolean {
  if (msg.parts.length === 0) return false;
  return msg.parts.every((p) => p.type === "tool-call");
}

export function mergeAssistantToolBursts(
  messages: ThreadMessage[],
): ThreadMessage[] {
  if (messages.length <= 1) return messages;
  const out: ThreadMessage[] = [];
  for (const msg of messages) {
    const tail = out[out.length - 1];
    if (
      msg.role === "assistant" &&
      isToolOnly(msg) &&
      tail !== undefined &&
      tail.role === "assistant"
    ) {
      // Merge: append the trailing tool-only message's parts onto
      // the prior assistant message. Status from the trailing
      // message (it has the freshest run state).
      const mergedParts: AssistantPart[] = [...tail.parts, ...msg.parts];
      const merged: AssistantMessage = {
        ...tail,
        parts: mergedParts,
        status: msg.status,
      };
      out[out.length - 1] = merged;
      continue;
    }
    out.push(msg);
  }
  return out;
}
