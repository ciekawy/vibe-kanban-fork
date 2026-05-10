// VIB-129 — full session-history replay on `/api/sessions/:id/events`.
//
// This file uses a real `Bun.serve` (per the VIB-127 lesson: synthetic
// `app.fetch(new Request(...))` doesn't exercise actual stream / socket
// behavior so SSE-ordering bugs would slip through). We:
//   • Seed a session in memory via `acquire()` pointing at a JSONL file
//     pre-populated with N `agui_event` lines (mixed with non-`agui_event`
//     lines that must be filtered out).
//   • Boot Bun.serve with `buildRoutes()`.
//   • Open a streaming `fetch` against `/events`, parse SSE frames as they
//     arrive, and assert: replay covers all N events in chronological
//     order before the first heartbeat / live event lands.
//   • Performance: a 100-event JSONL replays in < 500ms (per VIB-129 AC).
//
// We deliberately avoid the `runTurn` machinery — feeding pre-canned
// JSONL is the contract this route advertises (the JSONL file IS the
// canonical record), and decoupling the test from spawn/emitter timing
// keeps the wire-level replay assertions unambiguous.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRoutes } from '../server/routes.ts';
import { _resetForTest, acquire } from '../server/sessions.ts';
import type { AgUiEvent } from '../shared/agui-types.ts';

let tmpDir: string;
let sessionDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-history-'));
  sessionDir = join(tmpDir, '.sessions');
  mkdirSync(sessionDir, { recursive: true });
  process.env.AGENT_SHELL_SESSION_DIR = sessionDir;
});

afterEach(() => {
  _resetForTest();
  delete process.env.AGENT_SHELL_SESSION_DIR;
  rmSync(tmpDir, { recursive: true, force: true });
});

interface JsonlLine {
  t: number;
  kind: string;
  [k: string]: unknown;
}

// Seeds a fixture JSONL at `<sessionDir>/<id>.jsonl` and a stub log
// handle so `acquire()` accepts it. The route's replay reads the file
// from `s.log.path`, so we point the stub at the seeded file.
function seedSession(
  id: string,
  lines: JsonlLine[],
): { logPath: string } {
  const logPath = join(sessionDir, `${id}.jsonl`);
  const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  writeFileSync(logPath, text);
  const stubLog = {
    path: logPath,
    append: async () => {},
    close: async () => {},
  };
  const probe = acquire({ id, cwd: sessionDir, log: stubLog });
  if (probe.kind !== 'acquired') {
    throw new Error('seedSession: failed to acquire — leaked state?');
  }
  return { logPath };
}

interface SseRecord {
  event?: string;
  data?: string;
  comment?: string;
}

// Reads SSE frames from `res.body` until `predicate` is satisfied or
// `timeoutMs` elapses. Returns whatever frames were observed either way.
// Uses real socket reads so chunk boundaries reflect actual TCP behavior.
async function readSseUntil(
  res: Response,
  predicate: (records: SseRecord[]) => boolean,
  timeoutMs = 3000,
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

const SESSION_ID = '11111111-2222-4333-8444-555555555555';

describe('GET /api/sessions/:id/events history replay (VIB-129)', () => {
  it('replays all agui_event lines in chronological order; non-agui_event lines filtered', async () => {
    // Mixed bag: one full turn (RunStarted → text deltas → RunFinished)
    // plus housekeeping lines (`session_started`, `turn_summary`,
    // `cli_line`) that must NOT appear on the wire.
    seedSession(SESSION_ID, [
      { t: 1_000, kind: 'session_started', cwd: '/x', id: SESSION_ID },
      {
        t: 1_100,
        kind: 'agui_event',
        event: { type: 'RunStarted', threadId: SESSION_ID, runId: 'turn-1' },
      },
      {
        t: 1_200,
        kind: 'agui_event',
        event: {
          type: 'TextMessageStart',
          messageId: 'm-1',
          role: 'assistant',
        },
      },
      {
        t: 1_300,
        kind: 'agui_event',
        event: {
          type: 'TextMessageContent',
          messageId: 'm-1',
          delta: 'hello ',
        },
      },
      {
        t: 1_400,
        kind: 'agui_event',
        event: {
          type: 'TextMessageContent',
          messageId: 'm-1',
          delta: 'world',
        },
      },
      {
        t: 1_500,
        kind: 'agui_event',
        event: { type: 'TextMessageEnd', messageId: 'm-1' },
      },
      {
        t: 1_600,
        kind: 'agui_event',
        event: {
          type: 'RunFinished',
          threadId: SESSION_ID,
          runId: 'turn-1',
          outcome: { type: 'success' },
        },
      },
      {
        t: 1_700,
        kind: 'turn_summary',
        runId: 'turn-1',
        had_thinking: false,
        had_tool_calls: false,
      },
      { t: 1_800, kind: 'cli_line', line: { type: 'result' } },
    ]);

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events?replay=true`,
      );
      expect(res.status).toBe(200);
      const records = await readSseUntil(
        res,
        // Wait until the replay-complete sentinel arrives — that's the
        // signal the historical burst is fully on the wire.
        (rs) =>
          rs.some(
            (r) =>
              r.event === 'Custom' &&
              r.data !== undefined &&
              (JSON.parse(r.data) as { name?: string }).name ===
                'replay_complete',
          ),
        2000,
      );
      const agui = records.filter((r) => r.event && r.data);
      // Six historical events: RunStarted, TextMessageStart,
      // 2× TextMessageContent, TextMessageEnd, RunFinished. Plus the
      // VIB-129 R2 `replay_complete` sentinel as the trailing Custom
      // event marking the end of the historical burst.
      expect(agui.map((r) => r.event)).toEqual([
        'RunStarted',
        'TextMessageStart',
        'TextMessageContent',
        'TextMessageContent',
        'TextMessageEnd',
        'RunFinished',
        'Custom',
      ]);
      // Verify the message text is reconstructable from the deltas.
      const deltas = agui
        .filter((r) => r.event === 'TextMessageContent')
        .map((r) => (JSON.parse(r.data!) as { delta: string }).delta);
      expect(deltas.join('')).toBe('hello world');
      // Sentinel payload sanity-check: Custom { name: 'replay_complete',
      // value: { count: <historical-event-count> } }.
      const sentinel = agui.find((r) => r.event === 'Custom');
      const sentinelPayload = JSON.parse(sentinel!.data!) as {
        name: string;
        value: { count: number };
      };
      expect(sentinelPayload.name).toBe('replay_complete');
      expect(sentinelPayload.value.count).toBe(6);
    } finally {
      await server.stop(true);
    }
  });

  it('empty JSONL falls through to fresh-session synthetic RunStarted{session-init}', async () => {
    // Brand-new session — `session_started` line only, no agui_event
    // entries yet. The reducer's session-init carve-out (VIB-102) needs
    // a synthetic RunStarted to land the composer in `Ready`, NOT in
    // `(creating…)`.
    seedSession(SESSION_ID, [
      { t: 1_000, kind: 'session_started', cwd: '/x', id: SESSION_ID },
    ]);

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events?replay=true`,
      );
      const records = await readSseUntil(
        res,
        (rs) => rs.some((r) => r.event === 'RunStarted'),
        1000,
      );
      const first = records.find((r) => r.event !== undefined);
      expect(first?.event).toBe('RunStarted');
      const payload = JSON.parse(first!.data!) as {
        runId: string;
        threadId: string;
      };
      expect(payload.runId).toBe('session-init');
      expect(payload.threadId).toBe(SESSION_ID);
    } finally {
      await server.stop(true);
    }
  });

  it('100-event JSONL replays in < 500ms (perf AC)', async () => {
    // Construct 100 agui_event lines: 1 RunStarted + 98 TextMessageContent
    // deltas + 1 RunFinished. Realistic shape — a long assistant message
    // streaming token-by-token.
    const lines: JsonlLine[] = [
      { t: 1_000, kind: 'session_started', cwd: '/x', id: SESSION_ID },
      {
        t: 1_001,
        kind: 'agui_event',
        event: { type: 'RunStarted', threadId: SESSION_ID, runId: 'turn-1' },
      },
      {
        t: 1_002,
        kind: 'agui_event',
        event: {
          type: 'TextMessageStart',
          messageId: 'm-1',
          role: 'assistant',
        },
      },
    ];
    for (let i = 0; i < 97; i += 1) {
      lines.push({
        t: 1_003 + i,
        kind: 'agui_event',
        event: {
          type: 'TextMessageContent',
          messageId: 'm-1',
          delta: `t${i} `,
        },
      });
    }
    lines.push({
      t: 1_100,
      kind: 'agui_event',
      event: { type: 'TextMessageEnd', messageId: 'm-1' },
    });
    lines.push({
      t: 1_101,
      kind: 'agui_event',
      event: {
        type: 'RunFinished',
        threadId: SESSION_ID,
        runId: 'turn-1',
        outcome: { type: 'success' },
      },
    });
    seedSession(SESSION_ID, lines);

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const t0 = Date.now();
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events?replay=true`,
      );
      const records = await readSseUntil(
        res,
        (rs) =>
          rs.filter((r) => r.event === 'TextMessageContent').length >= 97,
        2000,
      );
      const elapsedMs = Date.now() - t0;
      // 1 RunStarted + 1 TextMessageStart + 97 TextMessageContent +
      // 1 TextMessageEnd + 1 RunFinished = 101 events with 'event:'.
      const agui = records.filter((r) => r.event && r.data);
      expect(agui.length).toBeGreaterThanOrEqual(101);
      expect(elapsedMs).toBeLessThan(500);
    } finally {
      await server.stop(true);
    }
  });

  it('returns 404 for an unknown session id', async () => {
    // Sanity: replay path is gated by `get(id)`, so an id with no
    // in-memory session 404s without trying to read a non-existent file.
    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/no-such-id/events`,
      );
      expect(res.status).toBe(404);
    } finally {
      await server.stop(true);
    }
  });

  it('skips malformed lines without dropping the rest of the replay', async () => {
    const logPath = join(sessionDir, `${SESSION_ID}.jsonl`);
    const validStart = JSON.stringify({
      t: 1,
      kind: 'agui_event',
      event: { type: 'RunStarted', threadId: SESSION_ID, runId: 'turn-1' },
    } satisfies JsonlLine & { event: AgUiEvent });
    const validEnd = JSON.stringify({
      t: 3,
      kind: 'agui_event',
      event: {
        type: 'RunFinished',
        threadId: SESSION_ID,
        runId: 'turn-1',
        outcome: { type: 'success' },
      },
    } satisfies JsonlLine & { event: AgUiEvent });
    writeFileSync(
      logPath,
      [validStart, '{ this is not json', validEnd].join('\n') + '\n',
    );
    const probe = acquire({
      id: SESSION_ID,
      cwd: sessionDir,
      log: { path: logPath, append: async () => {}, close: async () => {} },
    });
    expect(probe.kind).toBe('acquired');

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events?replay=true`,
      );
      const records = await readSseUntil(
        res,
        (rs) => rs.some((r) => r.event === 'RunFinished'),
        1500,
      );
      const events = records
        .filter((r) => r.event && r.data)
        .map((r) => r.event);
      // Both valid events emitted; malformed line silently skipped.
      // Replay-complete sentinel terminates the burst (VIB-129 R2).
      expect(events).toEqual(['RunStarted', 'RunFinished', 'Custom']);
    } finally {
      await server.stop(true);
    }
  });

  it('completed session with truncated JSONL falls through to VIB-108 minimal-replay (in-memory lastTurn)', async () => {
    // Round-1 review Finding 3: when an existing completed session has
    // its JSONL deleted/truncated externally but in-memory state still
    // has `lastRunStarted` + matching `lastTurn`, the replay branch
    // must NOT emit a stale `RunStarted` without the matching terminal
    // (which would land the reducer in `isRunning = true` despite the
    // session being finished). The route handles this by falling
    // through to the VIB-108 minimal-replay path on empty history,
    // which DOES include the matching terminal under the runId guard.
    const turnRunId = 'turn-finished';
    const logPath = join(sessionDir, `${SESSION_ID}.jsonl`);
    // Truncate to empty — simulates the externally-deleted-content case.
    writeFileSync(logPath, '');
    const probe = acquire({
      id: SESSION_ID,
      cwd: sessionDir,
      log: { path: logPath, append: async () => {}, close: async () => {} },
    });
    expect(probe.kind).toBe('acquired');
    if (probe.kind !== 'acquired') return;
    // Manually populate the in-memory state as if a turn had run and
    // completed (mirrors what `runTurn` would have set).
    probe.session.lastRunStarted = {
      type: 'RunStarted',
      threadId: SESSION_ID,
      runId: turnRunId,
    };
    probe.session.lastTurn = {
      runId: turnRunId,
      terminalEvent: {
        type: 'RunFinished',
        threadId: SESSION_ID,
        runId: turnRunId,
        outcome: { type: 'success' },
      },
    };

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events?replay=true`,
      );
      const records = await readSseUntil(
        res,
        (rs) => rs.some((r) => r.event === 'RunFinished'),
        1500,
      );
      const events = records
        .filter((r) => r.event && r.data)
        .map((r) => ({
          event: r.event,
          payload: JSON.parse(r.data!) as { runId?: string },
        }));
      // Wire MUST contain the in-memory `lastRunStarted` AND the
      // matching terminal — NOT just the RunStarted. Replay-complete
      // sentinel (VIB-129 R2) terminates the burst even when the
      // empty-history fallback path emitted only minimal-replay
      // events.
      expect(events.map((e) => e.event)).toEqual([
        'RunStarted',
        'RunFinished',
        'Custom',
      ]);
      expect(events[0]!.payload.runId).toBe(turnRunId);
      expect(events[1]!.payload.runId).toBe(turnRunId);
    } finally {
      await server.stop(true);
    }
  });

  it('mid-replay drop recovers: every ?replay=true GET delivers the full history independently (R2)', async () => {
    // Round-2 review (MAJOR): if the initial `?replay=true` stream
    // dies mid-history, the client must be able to retry with
    // `?replay=true` again and reconstruct the full transcript. The
    // backend contract this test pins:
    //   • Each `?replay=true` GET reads the JSONL fresh and emits
    //     every historical event + the trailing sentinel.
    //   • The server keeps NO per-client "I've already replayed to
    //     you" state — every replay is independent.
    // Recovery follows from independence: the frontend flip-on-
    // sentinel logic stays in `?replay=true` mode until it observes
    // the sentinel, so a drop before the sentinel triggers another
    // `?replay=true` GET and the client receives the full history
    // again from the top.
    //
    // We don't try to assert that the first connection sees only a
    // partial burst — the JSONL is small enough that the SSE writer
    // flushes everything in a single chunk, so the partial-receipt
    // window is microseconds and not portably observable. The
    // independence contract is the meaningful invariant; the
    // recovery semantics fall out of it for free.
    seedSession(SESSION_ID, [
      { t: 1, kind: 'session_started', cwd: '/x', id: SESSION_ID },
      {
        t: 2,
        kind: 'agui_event',
        event: { type: 'RunStarted', threadId: SESSION_ID, runId: 'turn-1' },
      },
      {
        t: 3,
        kind: 'agui_event',
        event: {
          type: 'TextMessageStart',
          messageId: 'm-1',
          role: 'assistant',
        },
      },
      {
        t: 4,
        kind: 'agui_event',
        event: {
          type: 'TextMessageContent',
          messageId: 'm-1',
          delta: 'hello',
        },
      },
      {
        t: 5,
        kind: 'agui_event',
        event: { type: 'TextMessageEnd', messageId: 'm-1' },
      },
      {
        t: 6,
        kind: 'agui_event',
        event: {
          type: 'RunFinished',
          threadId: SESSION_ID,
          runId: 'turn-1',
          outcome: { type: 'success' },
        },
      },
    ]);

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      // First attempt — open + cancel mid-stream. The cancel happens
      // immediately after the response headers arrive (we read just
      // enough to know the channel is live), simulating a transport
      // drop before the sentinel.
      const firstRes = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events?replay=true`,
      );
      try {
        await firstRes.body!.cancel();
      } catch {
        /* ignore — cancellation may race with stream completion */
      }

      // Second attempt — fresh `?replay=true` GET. The backend MUST
      // re-deliver the entire history independently of the prior
      // connection.
      const fullRes = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events?replay=true`,
      );
      const full = await readSseUntil(
        fullRes,
        (rs) =>
          rs.some(
            (r) =>
              r.event === 'Custom' &&
              r.data !== undefined &&
              (JSON.parse(r.data) as { name?: string }).name ===
                'replay_complete',
          ),
        2000,
      );
      const fullEvents = full
        .filter((r) => r.event && r.data)
        .map((r) => r.event);
      // Five historical events + the sentinel — independent of the
      // prior cancelled connection.
      expect(fullEvents).toEqual([
        'RunStarted',
        'TextMessageStart',
        'TextMessageContent',
        'TextMessageEnd',
        'RunFinished',
        'Custom',
      ]);
    } finally {
      await server.stop(true);
    }
  });

  it('warm reconnect (no ?replay=true) uses VIB-108 minimal replay, NOT full history', async () => {
    // Round-1 review Finding 1 / BLOCKER: when the frontend reconnects
    // after a transient SSE drop, the reducer state is already
    // populated. The route MUST NOT re-feed the full history (would
    // duplicate `TextMessageContent` / `ToolCallStart`, which are NOT
    // idempotent). The frontend signals "warm reconnect" by NOT
    // including `?replay=true`; the route falls through to VIB-108's
    // minimal `RunStarted` + matching-`lastTurn.terminalEvent` replay.
    const turnRunId = 'turn-warm';
    // Seed the JSONL with a full turn — what the in-memory state
    // already reflects from the prior live tail. The route reads
    // `s.log.path` (set by `seedSession` via `acquire`); we don't
    // need the path locally.
    seedSession(SESSION_ID, [
      { t: 1, kind: 'session_started', cwd: '/x', id: SESSION_ID },
      {
        t: 2,
        kind: 'agui_event',
        event: { type: 'RunStarted', threadId: SESSION_ID, runId: turnRunId },
      },
      {
        t: 3,
        kind: 'agui_event',
        event: {
          type: 'TextMessageStart',
          messageId: 'm-1',
          role: 'assistant',
        },
      },
      {
        t: 4,
        kind: 'agui_event',
        event: {
          type: 'TextMessageContent',
          messageId: 'm-1',
          delta: 'a long message',
        },
      },
      {
        t: 5,
        kind: 'agui_event',
        event: { type: 'TextMessageEnd', messageId: 'm-1' },
      },
      {
        t: 6,
        kind: 'agui_event',
        event: {
          type: 'RunFinished',
          threadId: SESSION_ID,
          runId: turnRunId,
          outcome: { type: 'success' },
        },
      },
    ]);
    // Mirror the in-memory state runTurn would have set.
    const live = (await import('../server/sessions.ts')).peek();
    if (live) {
      live.lastRunStarted = {
        type: 'RunStarted',
        threadId: SESSION_ID,
        runId: turnRunId,
      };
      live.lastTurn = {
        runId: turnRunId,
        terminalEvent: {
          type: 'RunFinished',
          threadId: SESSION_ID,
          runId: turnRunId,
          outcome: { type: 'success' },
        },
      };
    }

    const server = Bun.serve({
      port: 0,
      hostname: 'localhost',
      idleTimeout: 0,
      fetch: buildRoutes().fetch,
    });
    try {
      // Connect WITHOUT `?replay=true` — warm reconnect path.
      const res = await fetch(
        `http://localhost:${server.port}/api/sessions/${SESSION_ID}/events`,
      );
      const records = await readSseUntil(
        res,
        (rs) => rs.some((r) => r.event === 'RunFinished'),
        1500,
      );
      const events = records
        .filter((r) => r.event && r.data)
        .map((r) => r.event);
      // Wire is the minimal VIB-108 replay only — NO TextMessage
      // events from the JSONL. If full replay had leaked through, the
      // reducer would have duplicated content from the warm client's
      // already-populated state.
      expect(events).toEqual(['RunStarted', 'RunFinished']);
    } finally {
      await server.stop(true);
    }
  });
});
