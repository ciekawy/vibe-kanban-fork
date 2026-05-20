// VIB-195 — OpenAI Codex CLI executor adapter unit tests.
//
// Scope:
//   - `makeCodexLineParser` against the three real `codex exec --json`
//     fixtures captured at `test/fixtures/codex/`.
//   - `synthesiseStream` end-to-end against a stubbed `ReadableStream`
//     replay of each fixture, asserting that the synthesised output
//     contains the expected Claude-shaped events.
//   - `listCodexModels` runtime probe + fallback semantics via a
//     stubbed wrapper.
//   - `env.executor === "codex"` selector wiring.
//
// The real `codex` binary is NOT exercised here. That's covered by the
// manual smoke recipe in `codex-transcript-MAPPING.md` §"Live smoke
// recipe" and the live-fixture capture step that produced the fixtures
// in the first place.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import {
  CODEX_FALLBACK_MODELS,
  listCodexModels,
} from "../server/executor-models.ts";
import { makeCodexLineParser } from "../server/codex-transcript.ts";
import { synthesiseStream } from "../server/spawn-codex.ts";
import type { ParseState } from "../server/event-sources.ts";

const FIXTURES_DIR = join(import.meta.dir, "fixtures", "codex");

function readFixtureLines(name: string): string[] {
  const text = readFileSync(join(FIXTURES_DIR, name), "utf8");
  return text.split("\n").filter((l) => l.length > 0);
}

function runParserOver(lines: string[]): {
  emitted: string[];
  state: ParseState;
} {
  const parser = makeCodexLineParser();
  const state: ParseState = {
    messageId: "codex-test-msg",
    messageStarted: false,
    textBlockOpened: false,
    emittedAny: false,
  };
  const emitted: string[] = [];
  const dec = new TextDecoder();
  for (const line of lines) {
    for (const ev of parser(line, state)) {
      emitted.push(dec.decode(ev).trimEnd());
    }
  }
  return { emitted, state };
}

function fixtureToReadableStream(name: string): ReadableStream<Uint8Array> {
  const text = readFileSync(join(FIXTURES_DIR, name));
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(text));
      controller.close();
    },
  });
}

afterEach(() => {
  delete process.env.CODEX_WRAPPER;
});

// ─────────────────────────────────────────────────────────────────────
// Parser regression — drives the parser line-by-line against the three
// real fixtures.

describe("makeCodexLineParser", () => {
  it("emits message_start + one text block + state.emittedAny for the simple-greeting fixture", () => {
    const { emitted, state } = runParserOver(
      readFixtureLines("real-simple-greeting.jsonl"),
    );
    // thread.started + turn.started + turn.completed are filtered.
    // Only the single agent_message item emits.
    expect(state.messageStarted).toBe(true);
    expect(state.emittedAny).toBe(true);
    const types = emitted.map((line) => {
      try {
        const obj = JSON.parse(line) as {
          type?: string;
          event?: { type?: string };
        };
        return obj.event?.type ?? obj.type ?? "unknown";
      } catch {
        return "parse-error";
      }
    });
    // Expect: message_start, content_block_start (text), content_block_delta (text),
    // content_block_stop.
    expect(types).toContain("message_start");
    expect(types).toContain("content_block_start");
    expect(types).toContain("content_block_delta");
    expect(types).toContain("content_block_stop");
    // The text body should appear in a content_block_delta payload.
    const deltaLine = emitted.find(
      (l) => l.includes('"text_delta"') && l.includes('"Hi."'),
    );
    expect(deltaLine).toBeDefined();
  });

  it("emits tool_use + tool_result + interleaved text blocks for the rich-tool-use fixture", () => {
    const { emitted, state } = runParserOver(
      readFixtureLines("real-rich-tool-use.jsonl"),
    );
    expect(state.messageStarted).toBe(true);
    expect(state.emittedAny).toBe(true);
    // 3 command_execution items + 1 file_change item = 4 tool dispatches.
    const dispatches = emitted.filter(
      (l) => l.includes('"content_block_start"') && l.includes('"tool_use"'),
    );
    expect(dispatches.length).toBe(4);
    // 4 tool_result lines (one per item.completed for command/file_change).
    const results = emitted.filter(
      (l) => l.startsWith('{"type":"user"') && l.includes('"tool_result"'),
    );
    expect(results.length).toBe(4);
    // 3 agent_message items → 3 text blocks.
    const textStarts = emitted.filter(
      (l) => l.includes('"content_block_start"') && l.includes('"type":"text"'),
    );
    expect(textStarts.length).toBe(3);
    // Tool id correlation: every tool_result.tool_use_id matches a prior
    // tool_use.id. Spot-check item_1.
    const item1Use = dispatches.find((l) => l.includes('"id":"item_1"'));
    const item1Result = results.find((l) =>
      l.includes('"tool_use_id":"item_1"'),
    );
    expect(item1Use).toBeDefined();
    expect(item1Result).toBeDefined();
    // The shell command should appear in input_json_delta.
    const item1Args = emitted.find(
      (l) =>
        l.includes('"input_json_delta"') &&
        l.includes("/bin/bash -lc") &&
        l.includes("ls -la"),
    );
    expect(item1Args).toBeDefined();
    // The command output should appear in the matching tool_result body.
    const item1Out = results.find(
      (l) =>
        l.includes('"tool_use_id":"item_1"') &&
        l.includes("codex-events.jsonl"),
    );
    expect(item1Out).toBeDefined();
  });

  it("treats the math-reasoning fixture as a plain text turn (no reasoning surface)", () => {
    const { emitted, state } = runParserOver(
      readFixtureLines("real-math-reasoning.jsonl"),
    );
    expect(state.messageStarted).toBe(true);
    expect(state.emittedAny).toBe(true);
    // No tool dispatches.
    const dispatches = emitted.filter(
      (l) => l.includes('"content_block_start"') && l.includes('"tool_use"'),
    );
    expect(dispatches.length).toBe(0);
    // No thinking_delta — codex doesn't expose reasoning text via exec --json.
    const thinking = emitted.filter((l) => l.includes('"thinking_delta"'));
    expect(thinking.length).toBe(0);
    // One text block with the answer.
    const answer = emitted.find(
      (l) => l.includes('"text_delta"') && l.includes("391"),
    );
    expect(answer).toBeDefined();
  });

  it("does not emit message_start before any item.completed (lazy host open)", () => {
    const parser = makeCodexLineParser();
    const state: ParseState = {
      messageId: "codex-test-lazy",
      messageStarted: false,
      textBlockOpened: false,
      emittedAny: false,
    };
    const dec = new TextDecoder();
    const out: string[] = [];
    // Run only the framing events; expect no emissions.
    for (const line of [
      '{"type":"thread.started","thread_id":"abc"}',
      '{"type":"turn.started"}',
    ]) {
      for (const ev of parser(line, state)) {
        out.push(dec.decode(ev));
      }
    }
    expect(out).toEqual([]);
    expect(state.messageStarted).toBe(false);
    expect(state.emittedAny).toBe(false);
  });

  it("flips incompatibleSchema and stops emitting on a malformed first line", () => {
    const parser = makeCodexLineParser();
    const state: ParseState = {
      messageId: "codex-test-bad",
      messageStarted: false,
      textBlockOpened: false,
      emittedAny: false,
    };
    const dec = new TextDecoder();
    const out: string[] = [];
    // First line is well-formed JSON but missing `type` → sniff fails →
    // incompatible. Subsequent lines must be ignored.
    for (const ev of parser('{"foo":1}', state)) out.push(dec.decode(ev));
    for (const ev of parser(
      '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Hi"}}',
      state,
    ))
      out.push(dec.decode(ev));
    expect(out).toEqual([]);
    expect(state.emittedAny).toBe(false);
  });

  it("synthesises a defensive dispatch when item.completed arrives without a prior item.started", () => {
    const parser = makeCodexLineParser();
    const state: ParseState = {
      messageId: "codex-test-defense",
      messageStarted: false,
      textBlockOpened: false,
      emittedAny: false,
    };
    const dec = new TextDecoder();
    const out: string[] = [];
    for (const ev of parser(
      '{"type":"item.completed","item":{"id":"item_9","type":"command_execution","command":"echo hi","aggregated_output":"hi\\n","exit_code":0,"status":"completed"}}',
      state,
    ))
      out.push(dec.decode(ev).trimEnd());
    // Expect a tool_use dispatch synthesised first, then a tool_result.
    const types = out.map((l) => {
      try {
        const obj = JSON.parse(l) as {
          type?: string;
          event?: { type?: string };
        };
        return obj.event?.type ?? obj.type ?? "?";
      } catch {
        return "?";
      }
    });
    expect(types).toContain("content_block_start");
    expect(types).toContain("user");
    const dispatch = out.find(
      (l) => l.includes('"tool_use"') && l.includes('"item_9"'),
    );
    expect(dispatch).toBeDefined();
  });

  it("marks a non-zero exit code in the tool_result content", () => {
    const parser = makeCodexLineParser();
    const state: ParseState = {
      messageId: "codex-test-exit",
      messageStarted: false,
      textBlockOpened: false,
      emittedAny: false,
    };
    const dec = new TextDecoder();
    const out: string[] = [];
    for (const ev of parser(
      '{"type":"item.started","item":{"id":"item_7","type":"command_execution","command":"false","status":"in_progress"}}',
      state,
    ))
      out.push(dec.decode(ev).trimEnd());
    for (const ev of parser(
      '{"type":"item.completed","item":{"id":"item_7","type":"command_execution","command":"false","aggregated_output":"","exit_code":1,"status":"failed"}}',
      state,
    ))
      out.push(dec.decode(ev).trimEnd());
    const failureResult = out.find(
      (l) => l.startsWith('{"type":"user"') && l.includes("[exit code: 1"),
    );
    expect(failureResult).toBeDefined();
  });
});

// ─────────────────────────────────────────────────────────────────────
// synthesiseStream end-to-end against fixture stdout streams.

describe("synthesiseStream (codex)", () => {
  it("emits message_stop + result/success on a normal turn", async () => {
    const stream = fixtureToReadableStream("real-simple-greeting.jsonl");
    const chunks: string[] = [];
    const dec = new TextDecoder();
    for await (const c of synthesiseStream({
      stdout: stream,
      messageId: "codex-end-to-end",
      exited: Promise.resolve(0),
      stderrTail: () => "",
    })) {
      chunks.push(dec.decode(c));
    }
    const joined = chunks.join("");
    expect(joined).toContain('"message_start"');
    expect(joined).toContain('"text_delta"');
    expect(joined).toContain('"Hi."');
    expect(joined).toContain('"message_stop"');
    expect(joined).toContain('"subtype":"success"');
  });

  it("emits result/error with stderr tail when exit is non-zero and no events landed", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.close();
      },
    });
    const chunks: string[] = [];
    const dec = new TextDecoder();
    for await (const c of synthesiseStream({
      stdout: stream,
      messageId: "codex-err",
      exited: Promise.resolve(2),
      stderrTail: () => "Error: not logged in. Run `codex login`.",
    })) {
      chunks.push(dec.decode(c));
    }
    const joined = chunks.join("");
    expect(joined).toContain('"subtype":"error"');
    expect(joined).toContain("not logged in");
  });

  it("emits an empty text block + success on a silent-success edge case (exit 0, no events)", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.close();
      },
    });
    const chunks: string[] = [];
    const dec = new TextDecoder();
    for await (const c of synthesiseStream({
      stdout: stream,
      messageId: "codex-silent",
      exited: Promise.resolve(0),
      stderrTail: () => "",
    })) {
      chunks.push(dec.decode(c));
    }
    const joined = chunks.join("");
    expect(joined).toContain('"message_start"');
    expect(joined).toContain('"content_block_start"');
    expect(joined).toContain('"text_delta"');
    expect(joined).toContain('"message_stop"');
    expect(joined).toContain('"subtype":"success"');
  });

  it("suppresses terminal lines on cancel", async () => {
    const stream = fixtureToReadableStream("real-simple-greeting.jsonl");
    const chunks: string[] = [];
    const dec = new TextDecoder();
    for await (const c of synthesiseStream({
      stdout: stream,
      messageId: "codex-cancel",
      exited: Promise.resolve(0),
      stderrTail: () => "",
      isCancelled: () => true,
    })) {
      chunks.push(dec.decode(c));
    }
    // The stream may have started before cancel was checked — but no
    // terminal `result/*` line should appear once cancelled.
    const joined = chunks.join("");
    expect(joined).not.toContain('"subtype":"success"');
    expect(joined).not.toContain('"subtype":"error"');
  });
});

// ─────────────────────────────────────────────────────────────────────
// listCodexModels — runtime probe + fallback.

describe("listCodexModels", () => {
  function writeStub(script: string): string {
    const dir = mkdtempSync(join(tmpdir(), "codex-stub-"));
    const path = join(dir, "codex-stub.sh");
    writeFileSync(path, script, "utf8");
    chmodSync(path, 0o755);
    return path;
  }

  it("returns probed models (source=probe) when the wrapper prints a non-empty list", async () => {
    const stub = writeStub(
      `#!/usr/bin/env bash\nif [[ "$1" == "--list-models" ]]; then\n  echo "gpt-5.4"\n  echo "gpt-5.5"\n  exit 0\nfi\nexit 99\n`,
    );
    process.env.CODEX_WRAPPER = stub;
    const out = await listCodexModels();
    expect(out).toEqual([
      { id: "gpt-5.4", source: "probe" },
      { id: "gpt-5.5", source: "probe" },
    ]);
  });

  it("returns hardcoded fallback (source=fallback) when the wrapper exits non-zero", async () => {
    const stub = writeStub(`#!/usr/bin/env bash\necho "boom" >&2\nexit 1\n`);
    process.env.CODEX_WRAPPER = stub;
    const out = await listCodexModels();
    expect(out).toEqual(
      CODEX_FALLBACK_MODELS.map((id) => ({ id, source: "fallback" as const })),
    );
  });

  it("returns fallback when the wrapper prints empty output", async () => {
    const stub = writeStub(`#!/usr/bin/env bash\nexit 0\n`);
    process.env.CODEX_WRAPPER = stub;
    const out = await listCodexModels();
    expect(out).toEqual(
      CODEX_FALLBACK_MODELS.map((id) => ({ id, source: "fallback" as const })),
    );
  });

  it("returns fallback when the wrapper path is missing", async () => {
    process.env.CODEX_WRAPPER = "/nonexistent/codex-wrapper-stub.sh";
    const out = await listCodexModels();
    expect(out).toEqual(
      CODEX_FALLBACK_MODELS.map((id) => ({ id, source: "fallback" as const })),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────
// env.executor wiring — quick sanity that `codex` selector is honoured.

describe("env.executor (codex)", () => {
  afterEach(() => {
    delete process.env.AGENT_SHELL_EXECUTOR;
  });

  it("selects `codex` when AGENT_SHELL_EXECUTOR=codex", async () => {
    process.env.AGENT_SHELL_EXECUTOR = "codex";
    const { env } = await import("../server/env.ts");
    expect(env.executor).toBe("codex");
  });

  it("selects `agy` when AGENT_SHELL_EXECUTOR=agy", async () => {
    process.env.AGENT_SHELL_EXECUTOR = "agy";
    const { env } = await import("../server/env.ts");
    expect(env.executor).toBe("agy");
  });

  it("defaults to `claude` when AGENT_SHELL_EXECUTOR is unset", async () => {
    delete process.env.AGENT_SHELL_EXECUTOR;
    const { env } = await import("../server/env.ts");
    expect(env.executor).toBe("claude");
  });

  it("defaults to `claude` for unknown selector values", async () => {
    process.env.AGENT_SHELL_EXECUTOR = "gemini";
    const { env } = await import("../server/env.ts");
    expect(env.executor).toBe("claude");
  });
});
