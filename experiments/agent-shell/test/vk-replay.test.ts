// VIB-159 — VK session history replay.
//
// Two layers of coverage:
//   1. Unit: drive `replayVkSession` against fixture VK process JSONLs and
//      assert the AG-UI event sequence. Covers the LineBuffer reassembly
//      (one fixture line is split across two `Stdout` envelopes) and
//      the user-text harvest from `user` lines.
//   2. Integration: mount `buildRoutes()` on a real Bun.serve and hit
//      `GET /api/sessions/<vk-uuid>/events?replay=true`. Covers the
//      env-driven branch selection and the SSE wire shape (event names,
//      `replay_complete` sentinel).
//
// Fixtures mirror the real envelope shape captured during recon:
//   * `{"Stdout": "<chunk>"}` / `{"Stderr": "<chunk>"}` per line
//   * Stdout payloads concatenate to form stream-json lines (a single
//     stream-json line CAN span multiple envelopes)
//
// Negative case: a Codex-style fixture (JSON-RPC, no `type` field)
// produces a `vk_replay_skipped` Custom event and a synthetic
// RunFinished — never crashes.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRoutes } from '../server/routes.ts';
import { _resetForTest } from '../server/sessions.ts';
import { replayVkProcess, replayVkSession } from '../server/vk-replay.ts';
import type { AgUiEvent } from '../shared/agui-types.ts';

const FIXTURE_DIR = join(import.meta.dir, 'fixtures');
const CLAUDE_FIXTURE = join(FIXTURE_DIR, 'vk-claude-process.jsonl');
const CODEX_FIXTURE = join(FIXTURE_DIR, 'vk-codex-process.jsonl');
// VIB-164 — Claude session with thinking via partial-message
// `stream_event` mode (the real VK Claude executor path: VK runs claude
// with the equivalent of `--include-partial-messages`). Asserts the
// replay path produces `Custom { name: 'thinking' }` events.
const CLAUDE_THINKING_STREAM_FIXTURE = join(
  FIXTURE_DIR,
  'vk-claude-thinking-stream.jsonl',
);
// VIB-164 — Claude session with thinking via whole-message `assistant`
// line (the fallback path when partial-message events weren't captured).
// Asserts handleAssistantLine's `thinking` block branch is exercised
// through replay.
const CLAUDE_THINKING_WHOLE_FIXTURE = join(
  FIXTURE_DIR,
  'vk-claude-thinking-whole.jsonl',
);
// VIB-159 R1 (review-loop fix #2) — Claude process killed mid-stream:
// has 3 valid stream-json lines (system init, message_start,
// content_block_start text), then a 4th `Stdout` envelope whose inner
// payload is an unterminated `text_delta` line (no closing `}\n`).
// The Emitter never sees a `result` line; the inner LineBuffer.flush()
// returns one `invalid: syntax` parse result on EOF. Used by the
// `vk_replay_incomplete` diagnostic test below.
const CLAUDE_TRUNCATED_FIXTURE = join(FIXTURE_DIR, 'vk-claude-truncated.jsonl');

let tmpDir: string;
let nativeDir: string;
let vkDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-vk-replay-'));
  nativeDir = join(tmpDir, 'native');
  vkDir = join(tmpDir, 'vk');
  mkdirSync(nativeDir, { recursive: true });
  mkdirSync(vkDir, { recursive: true });
  process.env.AGENT_SHELL_SESSION_DIR = nativeDir;
  process.env.AGENT_SHELL_VK_SESSION_DIR = vkDir;
});

afterEach(() => {
  _resetForTest();
  delete process.env.AGENT_SHELL_SESSION_DIR;
  delete process.env.AGENT_SHELL_VK_SESSION_DIR;
  rmSync(tmpDir, { recursive: true, force: true });
});

// Place a fixture under `<vkDir>/<2-char-prefix>/<sessionId>/processes/<processId>.jsonl`
// and pin its mtime so multi-process replays sort deterministically.
function placeProcess(
  sessionId: string,
  processId: string,
  fixturePath: string,
  mtimeSec = 1_700_000_000,
): string {
  const prefix = sessionId.slice(0, 2);
  const dir = join(vkDir, prefix, sessionId, 'processes');
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, `${processId}.jsonl`);
  cpSync(fixturePath, dest);
  utimesSync(dest, mtimeSec, mtimeSec);
  return dest;
}

async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of gen) out.push(item);
  return out;
}

const CLAUDE_SESSION = '00bba3d5-26a2-4dc4-912d-bd48ece0859d';
const NON_CLAUDE_SESSION = 'a1bcdefa-1111-4222-8333-444455556666';

describe('replayVkProcess (unit)', () => {
  it('emits a non-trivial AG-UI event sequence for a Claude process', async () => {
    const path = placeProcess(CLAUDE_SESSION, 'p-claude-1', CLAUDE_FIXTURE);
    const events = await collect(
      replayVkProcess(path, CLAUDE_SESSION, 'p-claude-1'),
    );
    const types = events.map((e) => e.type);
    // RunStarted → user TextMessage triple → assistant TextMessage triple
    // (with chunked deltas reassembled into one continuous bubble) →
    // RunFinished. The vk_stderr Custom event lands BEFORE the system-
    // init stream line because the Stderr envelope is the first line in
    // the fixture; emit-order matches read-order on the wire.
    expect(types).toContain('RunStarted');
    expect(types).toContain('TextMessageStart');
    expect(types).toContain('TextMessageContent');
    expect(types).toContain('TextMessageEnd');
    expect(types).toContain('RunFinished');
    // vk_stderr is a Custom event surfaced from the leading Stderr envelope.
    const customs = events.filter((e) => e.type === 'Custom') as Array<
      Extract<AgUiEvent, { type: 'Custom' }>
    >;
    const customNames = customs.map((c) => c.name);
    expect(customNames).toContain('vk_stderr');
    expect(customNames).not.toContain('vk_replay_skipped');
    // User TextMessage triple — synthesised by handleParsedLine, not the
    // emitter. Two distinct messageIds: one user (vk-user-…), one
    // assistant (the upstream msg_vk_001 id). Both must produce a
    // matched Start/End pair.
    const textStarts = events.filter(
      (e) => e.type === 'TextMessageStart',
    ) as Array<Extract<AgUiEvent, { type: 'TextMessageStart' }>>;
    const userStart = textStarts.find((e) => e.role === 'user');
    expect(userStart).toBeDefined();
    expect(userStart!.messageId.startsWith('vk-user-vk-replay-p-claude-1-'))
      .toBe(true);
    const assistantStart = textStarts.find((e) => e.role === 'assistant');
    expect(assistantStart).toBeDefined();
    expect(assistantStart!.messageId).toBe('msg_vk_001');
    // Reconstructable assistant text — the chunked delta ("Hi from " split
    // across two Stdout envelopes) reassembles into the original.
    const assistantId = assistantStart!.messageId;
    const deltas = events
      .filter(
        (e): e is Extract<AgUiEvent, { type: 'TextMessageContent' }> =>
          e.type === 'TextMessageContent' && e.messageId === assistantId,
      )
      .map((e) => e.delta);
    expect(deltas.join('')).toBe('Hi from VK replay');
    // RunFinished comes from the `result` line — not synthesised — so
    // there's exactly ONE finished event for a happy-path turn.
    const finished = events.filter((e) => e.type === 'RunFinished');
    expect(finished).toHaveLength(1);
  });

  it('emits vk_replay_incomplete + synthetic RunFinished for a truncated Claude process (R1 fix #2)', async () => {
    // Pre-fix behavior: a Claude log killed mid-stream (no `result` line)
    // replayed as a clean RunFinished{success}, hiding the truncation
    // from the user. Post-fix: surface a `vk_replay_incomplete` Custom
    // event with `missingResult: true` so the UI can render a "may be
    // truncated" hint. Outcome stays `success` (we have no DB-side
    // process status to consult — per spike §4 the safe default).
    const sid = 'deadbeef-2222-4222-8222-222222222222';
    const path = placeProcess(sid, 'p-trunc-1', CLAUDE_TRUNCATED_FIXTURE);
    const events = await collect(replayVkProcess(path, sid, 'p-trunc-1'));
    const customs = events.filter(
      (e): e is Extract<AgUiEvent, { type: 'Custom' }> => e.type === 'Custom',
    );
    const incomplete = customs.find((c) => c.name === 'vk_replay_incomplete');
    expect(incomplete).toBeDefined();
    const value = incomplete!.value as {
      processId: string;
      runId: string;
      missingResult: boolean;
      invalidLines: number;
      oversizeLines: number;
    };
    expect(value.processId).toBe('p-trunc-1');
    expect(value.runId).toBe('vk-replay-p-trunc-1');
    expect(value.missingResult).toBe(true);
    // The trailing unterminated stream-json line lands as one
    // `invalid: syntax` LineBuffer.flush() result on EOF.
    expect(value.invalidLines).toBeGreaterThanOrEqual(1);
    // Even though the log is truncated, we still surface the partial
    // assistant content the user CAN see (the message-start opens the
    // host bubble; the `text_delta` was unterminated so its content
    // never landed on the wire — that's the truncation by definition).
    const assistantStart = events.find(
      (e) => e.type === 'TextMessageStart' && e.messageId === 'msg_trunc',
    );
    expect(assistantStart).toBeDefined();
    // Run still ends bracketed — the synthetic RunFinished kicks in
    // because the Emitter never finalised on a `result` line.
    const finished = events.filter((e) => e.type === 'RunFinished');
    expect(finished).toHaveLength(1);
    expect(
      (finished[0] as Extract<AgUiEvent, { type: 'RunFinished' }>).outcome,
    ).toEqual({ type: 'success' });
    // Should NOT also emit `vk_replay_skipped` — the process IS
    // Claude-shaped, just incomplete.
    expect(customs.find((c) => c.name === 'vk_replay_skipped')).toBeUndefined();
  });

  it('emits Custom thinking events from a partial-message stream-event thinking block (VIB-164)', async () => {
    // VK runs Claude with partial-message stream events: thinking arrives
    // as `content_block_start { type: thinking }` + N
    // `content_block_delta { thinking_delta }` + `content_block_stop`.
    // Pre-VIB-164 verification confirmed real VK sessions contain these
    // envelopes; this test pins the contract that replayVkProcess feeds
    // them through the Emitter so the reducer can build a thinking part.
    const sid = '11bba3d5-26a2-4dc4-912d-bd48ece08111';
    const path = placeProcess(sid, 'p-think-1', CLAUDE_THINKING_STREAM_FIXTURE);
    const events = await collect(replayVkProcess(path, sid, 'p-think-1'));
    const customs = events.filter(
      (e): e is Extract<AgUiEvent, { type: 'Custom' }> => e.type === 'Custom',
    );
    const thinking = customs.filter((c) => c.name === 'thinking');
    expect(thinking.length).toBeGreaterThanOrEqual(2);
    const reconstructed = thinking
      .map((c) => (c.value as { delta?: string }).delta ?? '')
      .join('');
    expect(reconstructed).toBe('Let me reason step by step.');
    // Each thinking event references the same assistant hostId — the
    // upstream `message.id`. Reducer keys thinking parts by this id, so
    // a wrong/missing messageId would prevent the thinking part from
    // attaching to the right assistant bubble.
    const ids = new Set(
      thinking.map((c) => (c.value as { messageId?: string }).messageId),
    );
    expect(ids).toEqual(new Set(['msg_vk_think_001']));
    // The host bubble that owns the thinking part must have been opened
    // by the emitter (lazy openHost on the first content block). Without
    // a TextMessageStart, the reducer would lazy-create the assistant
    // message — but checking the explicit Start here pins the partial-
    // message emitter's `openHost` contract.
    const start = events.find(
      (e) => e.type === 'TextMessageStart' && e.messageId === 'msg_vk_think_001',
    );
    expect(start).toBeDefined();
  });

  it('emits a Custom thinking event from a whole-message assistant thinking block (VIB-164)', async () => {
    // Fallback path: when VK captured only the whole-message `assistant`
    // line (no preceding stream_event partials), handleAssistantLine
    // walks `message.content` and emits Custom thinking for each
    // `{type:'thinking'}` block. This test pins that branch through replay.
    const sid = '22bba3d5-26a2-4dc4-912d-bd48ece08222';
    const path = placeProcess(sid, 'p-think-w', CLAUDE_THINKING_WHOLE_FIXTURE);
    const events = await collect(replayVkProcess(path, sid, 'p-think-w'));
    const customs = events.filter(
      (e): e is Extract<AgUiEvent, { type: 'Custom' }> => e.type === 'Custom',
    );
    const thinking = customs.filter((c) => c.name === 'thinking');
    expect(thinking).toHaveLength(1);
    const v = thinking[0]!.value as { messageId?: string; delta?: string };
    expect(v.messageId).toBe('msg_vk_think_whole_001');
    expect(v.delta).toBe('Whole-message reasoning here.');
  });

  it('emits vk_replay_skipped + synthetic RunFinished for a non-Claude process', async () => {
    const path = placeProcess(
      NON_CLAUDE_SESSION,
      'p-codex-1',
      CODEX_FIXTURE,
    );
    const events = await collect(
      replayVkProcess(path, NON_CLAUDE_SESSION, 'p-codex-1'),
    );
    const types = events.map((e) => e.type);
    // Bracketing pair must always exist — the reducer would strand
    // isRunning otherwise.
    expect(types[0]).toBe('RunStarted');
    expect(types[types.length - 1]).toBe('RunFinished');
    // No assistant text events for a non-Claude executor: the parser
    // rejects every line (no `type` field), so the emitter never fires.
    expect(types).not.toContain('TextMessageStart');
    expect(types).not.toContain('TextMessageContent');
    // vk_replay_skipped is the diagnostic notice telling the UI why
    // there's no transcript.
    const customs = events.filter(
      (e): e is Extract<AgUiEvent, { type: 'Custom' }> => e.type === 'Custom',
    );
    const skipped = customs.find((c) => c.name === 'vk_replay_skipped');
    expect(skipped).toBeDefined();
    expect((skipped!.value as { reason: string }).reason).toBe(
      'no_claude_lines',
    );
  });
});

describe('replayVkSession (unit)', () => {
  it('aggregates multiple processes in mtime order with a terminal pair', async () => {
    placeProcess(CLAUDE_SESSION, 'p-1', CLAUDE_FIXTURE, 1_700_000_001);
    placeProcess(CLAUDE_SESSION, 'p-2', CLAUDE_FIXTURE, 1_700_000_002);
    const events = await collect(replayVkSession(vkDir, CLAUDE_SESSION));
    // Two per-process RunStarted blocks (named vk-replay-<processId>) plus
    // a final terminal pair (vk-replay-terminal). Order: p-1 before p-2
    // because of the pinned mtimes; terminal last.
    const runStartIds = events
      .filter(
        (e): e is Extract<AgUiEvent, { type: 'RunStarted' }> =>
          e.type === 'RunStarted',
      )
      .map((e) => e.runId);
    expect(runStartIds).toEqual([
      'vk-replay-p-1',
      'vk-replay-p-2',
      'vk-replay-terminal',
    ]);
    const runFinishedIds = events
      .filter(
        (e): e is Extract<AgUiEvent, { type: 'RunFinished' }> =>
          e.type === 'RunFinished',
      )
      .map((e) => e.runId);
    // Each RunStarted has a matched RunFinished (from `result` for
    // process turns, synthetic for the terminal pair).
    expect(runFinishedIds).toEqual([
      'vk-replay-p-1',
      'vk-replay-p-2',
      'vk-replay-terminal',
    ]);
  });

  it('returns just a terminal pair for an unknown session id (graceful)', async () => {
    const events = await collect(
      replayVkSession(vkDir, 'deadbeef-0000-4000-8000-000000000000'),
    );
    const types = events.map((e) => e.type);
    expect(types).toEqual(['RunStarted', 'RunFinished']);
  });
});

describe('GET /api/sessions/:id/events (VIB-159 — VK route)', () => {
  it('serves AG-UI events for a VK session over SSE with a replay_complete sentinel', async () => {
    placeProcess(CLAUDE_SESSION, 'p-claude-1', CLAUDE_FIXTURE);

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${CLAUDE_SESSION}/events?replay=true`,
      );
      expect(res.status).toBe(200);
      // Drain the SSE stream until we see the replay_complete sentinel
      // (or 3s elapses, which would fail the assertion below).
      const records = await drainUntilSentinel(res, 3000);
      const eventNames = records.map((r) => r.event).filter(Boolean);
      expect(eventNames).toContain('RunStarted');
      expect(eventNames).toContain('TextMessageStart');
      expect(eventNames).toContain('TextMessageContent');
      expect(eventNames).toContain('RunFinished');
      // Final Custom event is the replay_complete sentinel — same shape
      // as the native disk-replay branch (history-replay.test.ts).
      const sentinel = records.findLast((r) => r.event === 'Custom');
      expect(sentinel).toBeDefined();
      const payload = JSON.parse(sentinel!.data!) as {
        name: string;
        value: { count: number };
      };
      expect(payload.name).toBe('replay_complete');
      expect(payload.value.count).toBeGreaterThan(0);
    } finally {
      await server.stop(true);
    }
  });

  it('returns a minimal terminal pair on warm-reconnect (no ?replay=true)', async () => {
    placeProcess(CLAUDE_SESSION, 'p-claude-1', CLAUDE_FIXTURE);

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${CLAUDE_SESSION}/events`,
      );
      expect(res.status).toBe(200);
      const records = await drainUntilClose(res, 2000);
      const eventNames = records.map((r) => r.event).filter(Boolean);
      // Warm-reconnect branch: ONE RunStarted + ONE RunFinished (no
      // history replay), so the reducer doesn't double-feed
      // non-idempotent content.
      expect(eventNames).toEqual(['RunStarted', 'RunFinished']);
    } finally {
      await server.stop(true);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// SSE drain helpers — local copies of the history-replay.test.ts pattern.

interface SseRecord {
  event?: string;
  data?: string;
  comment?: string;
}

async function drainUntilSentinel(
  res: Response,
  timeoutMs: number,
): Promise<SseRecord[]> {
  return drainUntil(
    res,
    (records) =>
      records.some(
        (r) =>
          r.event === 'Custom' &&
          r.data !== undefined &&
          (JSON.parse(r.data) as { name?: string }).name === 'replay_complete',
      ),
    timeoutMs,
  );
}

async function drainUntilClose(
  res: Response,
  timeoutMs: number,
): Promise<SseRecord[]> {
  // The warm-reconnect branch closes the stream after emitting two
  // events; readUntilClose returns when the reader signals done OR
  // when the deadline elapses.
  return drainUntil(res, () => false, timeoutMs);
}

async function drainUntil(
  res: Response,
  predicate: (records: SseRecord[]) => boolean,
  timeoutMs: number,
): Promise<SseRecord[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const records: SseRecord[] = [];
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const tick = (async () => {
        const { value, done } = await reader.read();
        if (done) return false as const;
        if (value) buffer += decoder.decode(value, { stream: true });
        return true as const;
      })();
      const timed = new Promise<'timeout'>((r) =>
        setTimeout(() => r('timeout'), remaining),
      );
      const winner = await Promise.race([tick, timed]);
      if (winner === 'timeout') break;
      if (winner === false) break;
      const parts = buffer.split(/\n\n/);
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        const lines = part.split('\n').map((l) => l.trimEnd());
        const rec: SseRecord = {};
        const dataLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith(':')) {
            rec.comment = (rec.comment ?? '') + line.slice(1).trim();
          } else if (line.startsWith('event:')) {
            rec.event = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length > 0) rec.data = dataLines.join('\n');
        if (rec.event || rec.data || rec.comment) records.push(rec);
      }
      if (predicate(records)) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already cancelled */
    }
  }
  return records;
}
