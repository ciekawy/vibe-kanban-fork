import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRoutes } from '../server/routes.ts';
import { _resetForTest } from '../server/sessions.ts';

const FIXTURE = resolve(import.meta.dir, 'fixtures/simple-greeting.jsonl');

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-sse-'));
  process.env.AGENT_SHELL_SESSION_DIR = join(tmpDir, '.sessions');
  process.env.AGENT_SHELL_MOCK_FIXTURE = FIXTURE;
});

afterEach(() => {
  _resetForTest();
  delete process.env.AGENT_SHELL_MOCK_FIXTURE;
  delete process.env.AGENT_SHELL_SESSION_DIR;
  delete process.env.AGENT_SHELL_MOCK_DELAY_MS;
  rmSync(tmpDir, { recursive: true, force: true });
});

async function postJson(
  app: ReturnType<typeof buildRoutes>,
  path: string,
  body: unknown,
) {
  return app.fetch(
    new Request(`http://t${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

interface SseRecord {
  event?: string;
  data?: string;
  comment?: string;
}

// Read SSE frames from a Response body. Stops once `predicate` says we've
// seen everything we care about, or after `timeoutMs`. Returns the records
// observed so far either way.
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
      // Split on blank lines; keep the trailing partial frame.
      const parts = buffer.split(/\n\n/);
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        const lines = part.split('\n').map((l) => l.trimEnd());
        const rec: SseRecord = {};
        const dataLines: string[] = [];
        const commentLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith(':')) {
            commentLines.push(line.slice(1).trim());
            continue;
          }
          if (line.startsWith('event:')) rec.event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) rec.data = dataLines.join('\n');
        if (commentLines.length > 0) rec.comment = commentLines.join('\n');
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

describe('GET /api/sessions/:id/events', () => {
  it('emits RunStarted{runId:"session-init"} on connect within 500ms', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const t0 = Date.now();
    const res = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    expect(res.status).toBe(200);
    const records = await readSseUntil(res, (rs) =>
      rs.some((r) => r.event === 'RunStarted'),
    );
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(1000);
    const start = records.find((r) => r.event === 'RunStarted');
    expect(start).toBeDefined();
    const payload = JSON.parse(start!.data!);
    expect(payload).toEqual({
      type: 'RunStarted',
      threadId: create.session_id,
      runId: 'session-init',
    });
  });

  it('returns 404 when the session does not exist', async () => {
    const app = buildRoutes();
    const res = await app.fetch(
      new Request('http://t/api/sessions/no-such-id/events'),
    );
    expect(res.status).toBe(404);
  });

  it('full turn yields user message events, then RunFinished', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    // Open SSE first; otherwise the events would race the start of the turn.
    const sseRes = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );

    // Drive a turn through the mock fixture.
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      { text: 'say hi' },
    );
    expect(r2.status).toBe(202);

    const records = await readSseUntil(sseRes, (rs) =>
      rs.some((r) => r.event === 'RunFinished'),
    );

    const types = records.map((r) => r.event).filter(Boolean);
    // Initial session-init RunStarted, then per-turn RunStarted, then user
    // TextMessage triple, then assistant deltas (Start/Content/End from the
    // stream_event-mode fixture), then a `RunFinished` terminal event.
    expect(types[0]).toBe('RunStarted');
    expect(types).toContain('TextMessageStart');
    expect(types).toContain('TextMessageContent');
    expect(types).toContain('TextMessageEnd');
    // The `simple-greeting` fixture is a success result.
    expect(types[types.length - 1]).toBe('RunFinished');
    const lastFinished = JSON.parse(
      records.filter((r) => r.event === 'RunFinished').pop()!.data!,
    );
    expect(lastFinished.outcome).toEqual({ type: 'success' });

    // STORY-02 Scenario 7 — JSONL log must contain BOTH cli_line and
    // agui_event entries for the same turn.
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${create.session_id}.jsonl`,
    );
    const text = await Bun.file(logPath).text();
    expect(text).toContain('"kind":"cli_line"');
    expect(text).toContain('"kind":"agui_event"');
  });

  it('a stream-iteration error surfaces a RunError on the channel (round-1 finding 1)', async () => {
    // Point the mock fixture at a missing path so the readable stream
    // errors during iteration. The client must observe `RunError` —
    // not a phantom never-completing turn.
    process.env.AGENT_SHELL_MOCK_FIXTURE = join(
      tmpDir,
      'no-such-fixture.jsonl',
    );
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const sseRes = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      { text: 'say hi' },
    );
    expect(r2.status).toBe(202);
    const records = await readSseUntil(sseRes, (rs) =>
      rs.some((r) => r.event === 'RunError'),
    );
    const runError = records.find((r) => r.event === 'RunError');
    expect(runError).toBeDefined();
    const payload = JSON.parse(runError!.data!);
    expect(payload.code).toMatch(/^stream_error|exit_/);
  });

  it('client handover does NOT trigger a spurious channel_lost RunError (round-1 finding 2)', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    // Start a turn so status === 'running' when handover happens.
    const sseA = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    await postJson(app, `/api/sessions/${create.session_id}/messages`, {
      text: 'say hi',
    });

    // Force a handover by opening a second SSE connection while the first
    // is still alive. The previous channel will be closed by the route's
    // onReady; the new channel must NOT receive a `channel_lost` RunError.
    const sseB = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );

    // Drain the new channel until RunFinished. Anywhere in this stream a
    // `channel_lost` would be a regression.
    const records = await readSseUntil(
      sseB,
      (rs) => rs.some((r) => r.event === 'RunFinished'),
      4000,
    );

    // Cancel the now-defunct first reader so it doesn't dangle.
    void sseA.body?.cancel();

    const channelLost = records.find(
      (r) =>
        r.event === 'RunError' &&
        r.data &&
        JSON.parse(r.data).code === 'channel_lost',
    );
    expect(channelLost).toBeUndefined();
  });

  it('replays terminal RunFinished on reconnect after a completed turn (VIB-108)', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    // Open SSE first, then drive a turn through to completion.
    const sseA = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    await postJson(app, `/api/sessions/${create.session_id}/messages`, {
      text: 'say hi',
    });
    const aRecords = await readSseUntil(sseA, (rs) =>
      rs.some((r) => r.event === 'RunFinished'),
    );
    const aFinished = aRecords.find((r) => r.event === 'RunFinished');
    expect(aFinished).toBeDefined();
    const turnRunId = JSON.parse(aFinished!.data!).runId as string;
    expect(turnRunId).toMatch(/^turn-/);
    // `readSseUntil` cancelled the reader on exit — channel A is closed.

    // Reconnect. The replay burst MUST include both the per-turn
    // `RunStarted` AND the matching `RunFinished` so the reducer's
    // `isRunning` flips back to false without any client-side change.
    const sseB = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    const bRecords = await readSseUntil(
      sseB,
      (rs) =>
        rs.some((r) => r.event === 'RunStarted') &&
        rs.some((r) => r.event === 'RunFinished'),
      2000,
    );

    const firstEvent = bRecords.find((r) => r.event !== undefined);
    expect(firstEvent?.event).toBe('RunStarted');
    const replayStart = JSON.parse(firstEvent!.data!);
    expect(replayStart.runId).toBe(turnRunId);

    const replayFinished = bRecords.find((r) => r.event === 'RunFinished');
    expect(replayFinished).toBeDefined();
    const replayPayload = JSON.parse(replayFinished!.data!);
    expect(replayPayload.runId).toBe(turnRunId);
    expect(replayPayload.outcome).toEqual({ type: 'success' });

    // Replay terminal must precede any other live events on the new wire.
    // (VIB-129 R1 fix: reconnects without `?replay=true` use the VIB-108
    // minimal-replay path, so `finishedIdx === startIdx + 1` holds. Full
    // history replay is exercised separately in `history-replay.test.ts`
    // and is gated on the explicit query param so warm reconnects don't
    // duplicate non-idempotent reducer state.)
    const startIdx = bRecords.findIndex((r) => r.event === 'RunStarted');
    const finishedIdx = bRecords.findIndex((r) => r.event === 'RunFinished');
    expect(finishedIdx).toBe(startIdx + 1);
  });

  it('replays terminal RunError on reconnect after a failed turn (VIB-108)', async () => {
    process.env.AGENT_SHELL_MOCK_FIXTURE = resolve(
      import.meta.dir,
      'fixtures/turn-error.jsonl',
    );
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    // Drive the turn without an active SSE listener (the per-turn
    // events go to the JSONL log only). This sidesteps the streamSSE
    // publication race the routes-level reconnect replay is unaffected
    // by — `lastRunStarted` and `lastTurn` are updated synchronously
    // inside `runTurn`, regardless of channel state.
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      { text: 'forced error' },
    );
    expect(r2.status).toBe(202);

    // Wait for the turn to land in the log.
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${create.session_id}.jsonl`,
    );
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const text = await Bun.file(logPath).text();
      if (text.includes('"kind":"turn_ended"')) break;
      await Bun.sleep(50);
    }

    // First connection — the replay burst must lead with the per-turn
    // `RunStarted` (NOT session-init) AND immediately include the
    // matching `RunError` so the reducer reaches `isRunning = false`.
    const sseB = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    const bRecords = await readSseUntil(
      sseB,
      (rs) =>
        rs.some((r) => r.event === 'RunStarted') &&
        rs.some((r) => r.event === 'RunError'),
      2000,
    );

    const firstEvent = bRecords.find((r) => r.event !== undefined);
    expect(firstEvent?.event).toBe('RunStarted');
    const replayStart = JSON.parse(firstEvent!.data!);
    expect(replayStart.runId).toMatch(/^turn-/);

    const replayError = bRecords.find((r) => r.event === 'RunError');
    expect(replayError).toBeDefined();

    const startIdx = bRecords.findIndex((r) => r.event === 'RunStarted');
    const errorIdx = bRecords.findIndex((r) => r.event === 'RunError');
    expect(errorIdx).toBe(startIdx + 1);
  });

  it('does NOT replay a stale terminal event for a different in-flight turn (VIB-108)', async () => {
    // Drive a fast turn to completion so `lastTurn` is set, then start a
    // SECOND turn (still in flight at reconnect). The new channel must
    // see the second turn's `RunStarted` but NOT a stale RunFinished
    // attributed to the first turn's runId — the runId guard prevents it.
    // (VIB-129 R1 fix: this reconnect has no `?replay=true` so the
    // VIB-108 minimal-replay path applies. The full-replay path is
    // tested separately in `history-replay.test.ts`.)
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    const sseA = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    await postJson(app, `/api/sessions/${create.session_id}/messages`, {
      text: 'first turn',
    });
    const aRecords = await readSseUntil(sseA, (rs) =>
      rs.some((r) => r.event === 'RunFinished'),
    );
    const firstRunId = JSON.parse(
      aRecords.find((r) => r.event === 'RunFinished')!.data!,
    ).runId as string;

    // Start the second turn before reconnecting.
    await postJson(app, `/api/sessions/${create.session_id}/messages`, {
      text: 'second turn',
    });

    // Reconnect mid-turn. The replayed `RunStarted` should reflect the
    // SECOND turn (lastRunStarted was overwritten in `runTurn`); the
    // stale terminal for the FIRST turn must not slip through.
    const sseB = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    const bRecords = await readSseUntil(
      sseB,
      (rs) => rs.some((r) => r.event === 'RunFinished'),
      4000,
    );

    const startEvents = bRecords.filter((r) => r.event === 'RunStarted');
    expect(startEvents.length).toBeGreaterThan(0);
    // The first event on the new wire must be the second turn's
    // `RunStarted`, not the first turn's.
    const firstStart = JSON.parse(startEvents[0]!.data!);
    expect(firstStart.runId).not.toBe(firstRunId);

    // Among `RunFinished` events received, none should reference the old
    // run id (i.e. no stale terminal replay).
    const finishedRunIds = bRecords
      .filter((r) => r.event === 'RunFinished')
      .map((r) => JSON.parse(r.data!).runId as string);
    expect(finishedRunIds).not.toContain(firstRunId);
  });

  it('replays terminal RunFinished{cancelled} on reconnect after a cancelled turn (VIB-108 round-1)', async () => {
    // Pace the fixture so the cancel route can interrupt the turn before
    // it self-terminates (the route-level `s.emitter?.cancel()` path is
    // distinct from `Emitter.handleResult`/`fail` and must also flow
    // through the sink's terminal capture).
    process.env.AGENT_SHELL_MOCK_DELAY_MS = '40';
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    const sseA = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    await postJson(app, `/api/sessions/${create.session_id}/messages`, {
      text: 'say hi',
    });

    // Wait until an ASSISTANT delta has streamed before issuing cancel.
    // `TextMessageContent` alone matches the synchronous user-echo
    // (`messageId` starts with `u-`) emitted in `runTurn` BEFORE
    // `spawnClaude`, which means `s.activeProc` can still be undefined
    // and `POST /cancel` would short-circuit on the `!s.activeProc` fast
    // path without exercising `s.emitter?.cancel()`. Filtering on
    // assistant-side `messageId` proves the spawn iteration is live.
    await readSseUntil(
      sseA,
      (rs) =>
        rs.some(
          (r) =>
            r.event === 'TextMessageContent' &&
            !(JSON.parse(r.data!).messageId as string).startsWith('u-'),
        ),
      2000,
    );

    const cancelRes = await postJson(
      app,
      `/api/sessions/${create.session_id}/cancel`,
      {},
    );
    expect(cancelRes.status).toBe(200);

    // Wait for the JSONL log to settle on a cancelled turn.
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${create.session_id}.jsonl`,
    );
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const text = await Bun.file(logPath).text();
      if (text.includes('"kind":"turn_ended"')) break;
      await Bun.sleep(50);
    }

    // Reconnect — the replay burst must lead with the per-turn
    // `RunStarted` AND immediately include the matching
    // `RunFinished{cancelled}` so the reducer marks the assistant
    // bubble as cancelled (status = incomplete/cancelled) without
    // requiring the next turn to start.
    const sseB = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    const bRecords = await readSseUntil(
      sseB,
      (rs) =>
        rs.some((r) => r.event === 'RunStarted') &&
        rs.some((r) => r.event === 'RunFinished'),
      2000,
    );

    const firstEvent = bRecords.find((r) => r.event !== undefined);
    expect(firstEvent?.event).toBe('RunStarted');
    const replayStart = JSON.parse(firstEvent!.data!);
    expect(replayStart.runId).toMatch(/^turn-/);

    const replayFinished = bRecords.find((r) => r.event === 'RunFinished');
    expect(replayFinished).toBeDefined();
    const replayPayload = JSON.parse(replayFinished!.data!);
    expect(replayPayload.runId).toBe(replayStart.runId);
    expect(replayPayload.outcome).toEqual({ type: 'cancelled' });

    // Replay terminal must come immediately after the replay RunStarted.
    // (VIB-129 R1 fix: this connect has no `?replay=true` so the
    // minimal-replay path applies.)
    const startIdx = bRecords.findIndex((r) => r.event === 'RunStarted');
    const finishedIdx = bRecords.findIndex((r) => r.event === 'RunFinished');
    expect(finishedIdx).toBe(startIdx + 1);
  });

  it('reconnect after disconnect-mid-turn replays terminal then channel_lost banner (VIB-108 round-1)', async () => {
    // Pace the fixture so we can disconnect mid-turn (status === running)
    // before the turn self-terminates. The per-turn server flow then keeps
    // running without a channel; lastTurn is captured. On reconnect, the
    // expected wire order is: RunStarted (replay) → matching terminal
    // (replay) → RunError{channel_lost} (existing channelLostMidTurn flow).
    //
    // VIB-129 R1 fix: the warm-reconnect path (no `?replay=true`) keeps
    // the original VIB-108 channel_lost banner so the client's already-
    // populated reducer can surface "you might have missed something".
    // The full-replay path (with `?replay=true`) suppresses channel_lost
    // because the replay covers history; that case is exercised by the
    // history-replay.test.ts suite (where reducer state is fresh).
    process.env.AGENT_SHELL_MOCK_DELAY_MS = '40';
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    const sseA = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    await postJson(app, `/api/sessions/${create.session_id}/messages`, {
      text: 'say hi',
    });

    // Wait for an ASSISTANT delta — the synchronous user-echo
    // (`messageId` starts with `u-`) is emitted before spawn, so a bare
    // `TextMessageContent` predicate would let us disconnect before the
    // turn is actually past spawn. `readSseUntil` then cancels its reader
    // on exit, which signals the server-side stream abort. With
    // `status === 'running'` and no handover in flight, the route's
    // `onClose` flips `s.channelLostMidTurn = true` — the flag that
    // produces the `RunError{channel_lost}` banner asserted below.
    await readSseUntil(
      sseA,
      (rs) =>
        rs.some(
          (r) =>
            r.event === 'TextMessageContent' &&
            !(JSON.parse(r.data!).messageId as string).startsWith('u-'),
        ),
      2000,
    );

    // Wait for the turn to complete on the server (no live channel).
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${create.session_id}.jsonl`,
    );
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const text = await Bun.file(logPath).text();
      if (text.includes('"kind":"turn_ended"')) break;
      await Bun.sleep(50);
    }

    // Reconnect. Required wire order: RunStarted (turn-*) → matching
    // RunFinished → RunError{channel_lost}.
    const sseB = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    const bRecords = await readSseUntil(
      sseB,
      (rs) => rs.some((r) => r.event === 'RunError'),
      2000,
    );

    const firstEvent = bRecords.find((r) => r.event !== undefined);
    expect(firstEvent?.event).toBe('RunStarted');
    expect(JSON.parse(firstEvent!.data!).runId).toMatch(/^turn-/);

    const finishedIdx = bRecords.findIndex((r) => r.event === 'RunFinished');
    const errorIdx = bRecords.findIndex((r) => r.event === 'RunError');
    expect(finishedIdx).toBeGreaterThanOrEqual(0);
    expect(errorIdx).toBeGreaterThan(finishedIdx);
    const errorPayload = JSON.parse(bRecords[errorIdx]!.data!);
    expect(errorPayload.code).toBe('channel_lost');
  });

  it('first event on a fresh SSE channel is RunStarted, even mid-turn (round-3 finding 1)', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    // Connect first client, start a turn so the per-turn sink is live.
    const sseA = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    await postJson(app, `/api/sessions/${create.session_id}/messages`, {
      text: 'say hi',
    });

    // Open the new channel WHILE the sink is still firing into A. The
    // wire on B must lead with a `RunStarted` (replay) — TD §3.2 + STORY-01
    // Scenario 4/5. Live deltas from the sink may sneak onto B's wire only
    // AFTER the replay; never before.
    const sseB = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/events`),
    );
    const records = await readSseUntil(
      sseB,
      (rs) => rs.some((r) => r.event === 'RunFinished'),
      4000,
    );
    void sseA.body?.cancel();

    // Find the first non-comment record (heartbeats are `:` only and
    // `readSseUntil` stores those under `comment`, not `event`).
    const firstEvent = records.find((r) => r.event !== undefined);
    expect(firstEvent?.event).toBe('RunStarted');
  });
});
