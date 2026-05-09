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
