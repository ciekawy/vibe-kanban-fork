#!/usr/bin/env bun
// VIB-195 — live smoke harness for the codex CLI adapter.
//
// Spawns the real wrapper at `.holicode/scripts/codex-exec.sh` against
// a small test prompt, pipes its stdout through the full
// `synthesiseStream` pipeline, and prints the synthesised Claude-shaped
// JSONL events to stdout. Used to validate the adapter end-to-end on a
// workspace where `codex login` has been run once. Per VIB-194 lesson:
// live smoke is non-negotiable before declaring the executor done.
//
// Usage:
//   bun experiments/agent-shell/scripts/smoke-codex.ts [PROMPT]
//
// Defaults to a quick "say hi" prompt if no argument is given.

import { spawnCodex } from "../server/spawn-codex.ts";

const prompt =
  process.argv.slice(2).join(" ") || "Say hi in one short sentence.";
const cwd = process.env.SMOKE_CWD || "/tmp";

console.log(`[smoke] prompt: ${JSON.stringify(prompt)}`);
console.log(`[smoke] cwd: ${cwd}`);
console.log("[smoke] synthesised stream:");

const handle = spawnCodex({ cwd, prompt });

const dec = new TextDecoder();
let eventCount = 0;
let toolUseCount = 0;
let textDeltaCount = 0;
let toolResultCount = 0;
let resultLine = "";

for await (const chunk of handle.stdout) {
  const text = dec.decode(chunk);
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    eventCount++;
    if (line.includes('"tool_use"') && line.includes('"content_block_start"'))
      toolUseCount++;
    if (line.includes('"text_delta"')) textDeltaCount++;
    if (line.startsWith('{"type":"user"') && line.includes('"tool_result"'))
      toolResultCount++;
    if (line.startsWith('{"type":"result"')) resultLine = line;
    console.log(line);
  }
}

const { code } = await handle.exited;

console.log(`\n[smoke] exit=${code}`);
console.log(`[smoke] events emitted: ${eventCount}`);
console.log(`[smoke] tool_use blocks: ${toolUseCount}`);
console.log(`[smoke] text_delta events: ${textDeltaCount}`);
console.log(`[smoke] tool_result lines: ${toolResultCount}`);
console.log(`[smoke] terminal: ${resultLine || "(none)"}`);

if (!resultLine.includes('"subtype":"success"')) {
  console.error(
    `[smoke] FAIL — expected a result/success terminal line; got: ${resultLine}`,
  );
  process.exit(1);
}
console.log("[smoke] OK — adapter emitted a result/success terminal line.");
