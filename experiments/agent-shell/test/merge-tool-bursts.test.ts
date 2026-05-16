// VIB-184 — cross-message tool-burst merging.
//
// Reproduces the dogfood-observed pattern where real Claude agentic
// flows emit a fresh `message.id` after each tool_result, producing
// consecutive single-tool assistant ThreadMessages that the prior
// VIB-138 grouping couldn't fold.

import { describe, it, expect } from "bun:test";
import { mergeAssistantToolBursts } from "../web/runtime/mergeToolBursts.ts";
import type {
  AssistantMessage,
  AssistantPart,
  ThreadMessage,
} from "../web/runtime/types.ts";

const tc = (id: string, name = "Read", args = "{}"): AssistantPart => ({
  type: "tool-call",
  toolCallId: id,
  toolCallName: name,
  argsJson: args,
});
const tx = (text: string): AssistantPart => ({ type: "text", text });
const th = (thinking: string): AssistantPart => ({
  type: "thinking",
  thinking,
});

const a = (
  id: string,
  parts: AssistantPart[],
  status: AssistantMessage["status"] = { type: "complete", reason: "stop" },
): AssistantMessage => ({ id, role: "assistant", parts, status });

const u = (id: string, text: string): ThreadMessage => ({
  id,
  role: "user",
  text,
});

describe("mergeAssistantToolBursts", () => {
  it("returns input unchanged for empty / singleton lists", () => {
    expect(mergeAssistantToolBursts([])).toEqual([]);
    const one: ThreadMessage[] = [a("m1", [tc("t1")])];
    expect(mergeAssistantToolBursts(one)).toBe(one);
  });

  it("merges two consecutive single-tool assistant messages", () => {
    const input: ThreadMessage[] = [
      a("m1", [tc("t1", "Read")]),
      a("m2", [tc("t2", "Bash")]),
    ];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(1);
    const merged = out[0] as AssistantMessage;
    expect(merged.id).toBe("m1");
    expect(
      merged.parts.map((p) => (p as { toolCallName?: string }).toolCallName),
    ).toEqual(["Read", "Bash"]);
  });

  it("merges a [text, tool] message with a following [tool] message", () => {
    const input: ThreadMessage[] = [
      a("m1", [tx("I will read first"), tc("t1", "Read")]),
      a("m2", [tc("t2", "Bash")]),
    ];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(1);
    const merged = out[0] as AssistantMessage;
    expect(merged.id).toBe("m1");
    expect(merged.parts.length).toBe(3);
    expect(merged.parts[0].type).toBe("text");
    expect((merged.parts[1] as { toolCallName: string }).toolCallName).toBe(
      "Read",
    );
    expect((merged.parts[2] as { toolCallName: string }).toolCallName).toBe(
      "Bash",
    );
  });

  it("chains multiple tool-only messages into one fold", () => {
    const input: ThreadMessage[] = [
      a("m1", [tc("t1", "Read")]),
      a("m2", [tc("t2", "Read")]),
      a("m3", [tc("t3", "Bash")]),
      a("m4", [tc("t4", "Edit")]),
    ];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(1);
    const merged = out[0] as AssistantMessage;
    expect(
      merged.parts.map((p) => (p as { toolCallName?: string }).toolCallName),
    ).toEqual(["Read", "Read", "Bash", "Edit"]);
  });

  it("does NOT merge across a user message", () => {
    const input: ThreadMessage[] = [
      a("m1", [tc("t1", "Read")]),
      u("u1", "follow-up question"),
      a("m2", [tc("t2", "Bash")]),
    ];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(3);
    expect(out[0].role).toBe("assistant");
    expect(out[1].role).toBe("user");
    expect(out[2].role).toBe("assistant");
  });

  it("does NOT merge a message that contains text into the prior", () => {
    // The trailing message has text — it represents the next user-
    // facing reply ("OK so now I will…"), even if it ALSO carries a
    // tool. Pulling it into the prior message would collapse the
    // distinct conversational beats.
    const input: ThreadMessage[] = [
      a("m1", [tc("t1", "Read")]),
      a("m2", [tx("Now running"), tc("t2", "Bash")]),
    ];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(2);
    expect(out[0].role).toBe("assistant");
    expect((out[0] as AssistantMessage).id).toBe("m1");
    expect((out[1] as AssistantMessage).id).toBe("m2");
  });

  it("does NOT merge a message that contains thinking into the prior", () => {
    const input: ThreadMessage[] = [
      a("m1", [tc("t1", "Read")]),
      a("m2", [th("hm"), tc("t2", "Bash")]),
    ];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(2);
  });

  it("keeps the trailing message status (running while streaming)", () => {
    const input: ThreadMessage[] = [
      a("m1", [tc("t1", "Read")], { type: "complete", reason: "stop" }),
      a("m2", [tc("t2", "Bash")], { type: "running" }),
    ];
    const out = mergeAssistantToolBursts(input);
    const merged = out[0] as AssistantMessage;
    expect(merged.status).toEqual({ type: "running" });
  });

  it("preserves the empty-message case (no parts) untouched", () => {
    // A streaming message that hasn't emitted any block yet has
    // parts.length === 0. It's NOT tool-only — merging would drop
    // its identity. Treat as a passthrough.
    const empty = a("m2", [], { type: "running" });
    const input: ThreadMessage[] = [a("m1", [tc("t1", "Read")]), empty];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(2);
  });

  it("mixed scenario — user, assistant burst, user, assistant singleton", () => {
    // The realistic shape after several agentic exchanges. Two tool-
    // only messages following the first assistant fold; the user's
    // follow-up breaks the chain; the final assistant message stands
    // alone (no trailing tool-only siblings).
    const input: ThreadMessage[] = [
      u("u1", "do stuff"),
      a("m1", [tx("OK reading"), tc("t1", "Read")]),
      a("m2", [tc("t2", "Read")]),
      a("m3", [tc("t3", "Bash")]),
      u("u2", "thanks"),
      a("m4", [tx("You are welcome")]),
    ];
    const out = mergeAssistantToolBursts(input);
    expect(out).toHaveLength(4);
    expect(out[0].role).toBe("user");
    expect(out[1].role).toBe("assistant");
    expect((out[1] as AssistantMessage).parts.length).toBe(4); // text + 3 tools
    expect(out[2].role).toBe("user");
    expect(out[3].role).toBe("assistant");
  });
});
