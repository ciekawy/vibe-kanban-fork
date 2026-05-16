// VIB-169 — route-level integration coverage for the mailbox endpoints.
// The pure-fn tests live in `test/mailbox.test.ts`; this file exercises:
//   • POST /api/sessions/:id/pending with the new `EnqueueAck` response
//     shape (queued + per-peer / total-cap / scheduler-coalesce paths).
//   • GET /api/sessions/:id/mailbox snapshot.
//   • End-to-end drain via the existing fixture-replay path: confirms
//     the mailbox is drained at the next successful turn boundary and
//     that a `mailbox_drained` Custom AG-UI event lands on the SSE wire
//     in the right order relative to `MidTurnDelivered`.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRoutes } from '../server/routes.ts';
import { _resetForTest, acquire } from '../server/sessions.ts';
import { openLog } from '../server/log.ts';

const FIXTURE = resolve(import.meta.dir, 'fixtures/simple-greeting.jsonl');

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-mailbox-routes-'));
  process.env.AGENT_SHELL_SESSION_DIR = join(tmpDir, '.sessions');
  process.env.AGENT_SHELL_MOCK_FIXTURE = FIXTURE;
});

afterEach(() => {
  _resetForTest();
  delete process.env.AGENT_SHELL_MOCK_FIXTURE;
  delete process.env.AGENT_SHELL_SESSION_DIR;
  delete process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA;
  delete process.env.AGENT_SHELL_MAILBOX_TOTAL_CAP;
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

// Force a synthetic in-memory session into the `running` state so we can
// POST /pending without going through the full claude-spawn dance. The
// route layer only checks `status === 'running'` to admit /pending; the
// rest of the path is pure mailbox-module + AG-UI emit.
async function bootRunning(id: string) {
  await Bun.write(
    join(process.env.AGENT_SHELL_SESSION_DIR!, '.keep'),
    '',
  ).catch(() => undefined);
  const log = await openLog(id);
  const r = acquire({ cwd: tmpDir, id, log });
  if (r.kind !== 'acquired') throw new Error('acquire failed');
  r.session.status = 'running';
  r.session.currentRunId = 'turn-fixture';
  return r.session;
}

describe('POST /api/sessions/:id/pending — EnqueueAck (VIB-169)', () => {
  it('returns 202 with status:queued + pending id on the happy path', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001001');
    const res = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'hi',
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('queued');
    expect(typeof body.id).toBe('string');
    expect((body.id as string).startsWith('pending-')).toBe(true);
    expect(body.position).toBe(1);
    expect(s.mailbox.length).toBe(1);
    expect(s.mailbox[0]!.source).toBe('user');
  });

  it('accepts source=agent + fromSessionId and tags the envelope', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001002');
    const res = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'q1',
      source: 'agent',
      fromSessionId: 'peer-b',
      invocationId: 'Iv1',
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('queued');
    expect(s.mailbox[0]!.source).toBe('agent');
    expect(s.mailbox[0]!.fromSessionId).toBe('peer-b');
    expect(s.mailbox[0]!.invocationId).toBe('Iv1');
  });

  it('rejects sender_quota_exceeded with status 429 + EnqueueAck rejected shape', async () => {
    process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA = '2';
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001003');
    for (let i = 0; i < 2; i += 1) {
      const ok = await postJson(app, `/api/sessions/${s.id}/pending`, {
        text: `q${i}`,
        source: 'agent',
        fromSessionId: 'peer-b',
      });
      expect(ok.status).toBe(202);
    }
    const overflow = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'q3',
      source: 'agent',
      fromSessionId: 'peer-b',
    });
    expect(overflow.status).toBe(429);
    const body = (await overflow.json()) as Record<string, unknown>;
    expect(body.status).toBe('rejected');
    expect(body.reason).toBe('sender_quota_exceeded');
    // Compat alias so the existing composer surfaces a readable message
    // via `body.error` (see web/runtime/useAgentShellRuntime.ts).
    expect(body.error).toBe('sender_quota_exceeded');
  });

  it('rejects mailbox_full with 429 once total cap is reached; user lane bypasses cap', async () => {
    process.env.AGENT_SHELL_MAILBOX_TOTAL_CAP = '2';
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001004');
    // Two agent entries fill the cap.
    for (let i = 0; i < 2; i += 1) {
      const ok = await postJson(app, `/api/sessions/${s.id}/pending`, {
        text: `q${i}`,
        source: 'agent',
        fromSessionId: `peer-${i}`,
      });
      expect(ok.status).toBe(202);
    }
    const overflow = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'q-overflow',
      source: 'agent',
      fromSessionId: 'peer-extra',
    });
    expect(overflow.status).toBe(429);
    const body = (await overflow.json()) as Record<string, unknown>;
    expect(body.reason).toBe('mailbox_full');
    // User passes anyway (lane is exempt from the global cap).
    const userOk = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'urgent',
    });
    expect(userOk.status).toBe(202);
    expect(s.mailbox.length).toBe(3);
  });

  it('scheduler coalesce: same schedulerRuleId replaces existing entry', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001005');
    const first = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'wake1',
      source: 'scheduler',
      schedulerRuleId: 'R1',
    });
    const firstBody = (await first.json()) as { id: string };
    const second = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'wake2',
      source: 'scheduler',
      schedulerRuleId: 'R1',
    });
    expect(second.status).toBe(202);
    const secondBody = (await second.json()) as Record<string, unknown>;
    expect(secondBody.replacedId).toBe(firstBody.id);
    expect(s.mailbox.length).toBe(1);
    expect(s.mailbox[0]!.text).toBe('wake2');
  });

  it('still returns 409 when the session is idle (no_running_turn — pre-existing VIB-151 behavior)', async () => {
    const app = buildRoutes();
    // Create via the route so the session is acquire'd in `ready` (idle).
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const res = await postJson(app, `/api/sessions/${create.session_id}/pending`, {
      text: 'hi',
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('no_running_turn');
  });
});

describe('GET /api/sessions/:id/mailbox — snapshot (VIB-169)', () => {
  it('returns empty entries for a fresh session', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const res = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}/mailbox`),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.session_id).toBe(create.session_id);
    expect(body.entries).toEqual([]);
  });

  it('returns the live mailbox shape with envelope fields populated', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001006');
    await postJson(app, `/api/sessions/${s.id}/pending`, { text: 'u1' });
    await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'a1',
      source: 'agent',
      fromSessionId: 'peer-c',
      invocationId: 'Iv9',
    });
    const res = await app.fetch(
      new Request(`http://t/api/sessions/${s.id}/mailbox`),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      session_id: string;
      entries: Array<Record<string, unknown>>;
    };
    expect(body.entries.length).toBe(2);
    expect(body.entries[0]!.source).toBe('user');
    expect(body.entries[1]!.source).toBe('agent');
    expect(body.entries[1]!.fromSessionId).toBe('peer-c');
    expect(body.entries[1]!.invocationId).toBe('Iv9');
  });

  it('returns 404 for an unknown session id', async () => {
    const app = buildRoutes();
    const res = await app.fetch(
      new Request(
        'http://t/api/sessions/00000000-0000-4000-8000-aaaaaaaaaaaa/mailbox',
      ),
    );
    expect(res.status).toBe(404);
  });
});

describe('runTurnLoop — mailbox_drained Custom event (VIB-169)', () => {
  // End-to-end: POST /messages kicks the fixture turn loop. Between
  // the route returning 202 and the turn finishing, push an entry into
  // the mailbox so the drain step fires at the success boundary. After
  // the turn settles we inspect the JSONL log for the AG-UI events
  // (`emitMidTurnEvent` writes both to the SSE channel and the log).
  it('emits Custom { name: "mailbox_drained" } with source-tagged drained list after a successful turn boundary', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };

    // Slow the fixture so we have a real mid-turn window. The fixture
    // path supports a per-line delay via AGENT_SHELL_MOCK_DELAY_MS so
    // we can race a POST /pending against the in-flight turn.
    process.env.AGENT_SHELL_MOCK_DELAY_MS = '20';
    const startTurn = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      { text: 'hello' },
    );
    expect(startTurn.status).toBe(202);

    // Race the in-flight turn: push a mid-turn agent message so the
    // drained list is multi-source.
    const pendUser = await postJson(
      app,
      `/api/sessions/${create.session_id}/pending`,
      { text: 'follow-up' },
    );
    expect(pendUser.status).toBe(202);
    const pendAgent = await postJson(
      app,
      `/api/sessions/${create.session_id}/pending`,
      {
        text: 'peer-q',
        source: 'agent',
        fromSessionId: 'peer-x',
        invocationId: 'IvX',
      },
    );
    expect(pendAgent.status).toBe(202);

    // Wait for two turn_ended lines: the original + the drained re-entry.
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${create.session_id}.jsonl`,
    );
    const deadline = Date.now() + 10_000;
    let text = '';
    while (Date.now() < deadline) {
      text = await Bun.file(logPath).text();
      const endedCount = text.match(/"kind":"turn_ended"/g)?.length ?? 0;
      if (endedCount >= 2) break;
      await Bun.sleep(20);
    }

    // Parse out the agui_event entries.
    type EventLine = { kind: string; event?: Record<string, unknown> };
    const lines = text
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as EventLine);
    const eventTypes = lines
      .filter((l) => l.kind === 'agui_event')
      .map((l) => l.event?.type as string);

    // MidTurnDelivered must precede mailbox_drained Custom event.
    const deliveredIdx = lines.findIndex(
      (l) => l.kind === 'agui_event' && l.event?.type === 'MidTurnDelivered',
    );
    const drainedIdx = lines.findIndex(
      (l) =>
        l.kind === 'agui_event' &&
        l.event?.type === 'Custom' &&
        (l.event as { name?: string }).name === 'mailbox_drained',
    );
    expect(deliveredIdx).toBeGreaterThanOrEqual(0);
    expect(drainedIdx).toBeGreaterThanOrEqual(0);
    expect(drainedIdx).toBeGreaterThan(deliveredIdx);

    // Shape check on the Custom event value.
    const customLine = lines[drainedIdx]!;
    const value = (customLine.event as { value?: Record<string, unknown> })
      .value ?? {};
    const drained = value.drained as Array<Record<string, unknown>>;
    expect(Array.isArray(drained)).toBe(true);
    expect(drained.length).toBe(2);
    // Weighted RR: user lane drains first (issue acceptance criterion
    // example). With one user + one agent message in flight, the user
    // entry leads the drained list.
    expect(drained[0]!.source).toBe('user');
    expect(drained[1]!.source).toBe('agent');
    expect(drained[1]!.fromSessionId).toBe('peer-x');
    expect(typeof value.runId).toBe('string');

    // The pre-existing mid_turn_drained JSONL line now carries per-
    // source counts for forensic queries.
    const drainedLog = lines.find((l) => l.kind === 'mid_turn_drained');
    expect(drainedLog).toBeDefined();
    expect((drainedLog as unknown as { sources?: Record<string, number> }).sources).toEqual({
      user: 1,
      agent: 1,
      scheduler: 0,
      system: 0,
    });

    // Sanity: AG-UI types observed in chronological order.
    expect(eventTypes).toContain('RunStarted');
    expect(eventTypes).toContain('RunFinished');
  }, 15_000);
});

describe('parseEnqueueInput — body normalisation (VIB-169)', () => {
  // VIB-169 round-1 review finding #1 — unknown source values are
  // preserved through parsing so the mailbox layer can reject them
  // explicitly. Prior behavior (silent downgrade to 'user') let
  // peer/scheduler floods masquerade as the unbounded user lane.
  it('rejects unknown source values with 400 invalid_source', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001007');
    const res = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'hi',
      source: 'cron',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('rejected');
    expect(body.reason).toBe('invalid_source');
    expect(s.mailbox.length).toBe(0);
  });

  it('rejects agent envelope without fromSessionId with 400 agent_requires_from_session_id', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001008');
    const res = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'q',
      source: 'agent',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.reason).toBe('agent_requires_from_session_id');
    expect(s.mailbox.length).toBe(0);
  });

  it('rejects scheduler envelope without schedulerRuleId with 400 scheduler_requires_rule_id', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001009');
    const res = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'wake',
      source: 'scheduler',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.reason).toBe('scheduler_requires_rule_id');
    expect(s.mailbox.length).toBe(0);
  });
});

describe('POST /pending during drainInProgress window (VIB-169 finding #3)', () => {
  // VIB-169 round-1 review finding #3 — a peer/scheduler message that
  // races the boundary between turn N's finally (`status='ready'`,
  // `drainInProgress=true`) and turn N+1's status flip used to be
  // 409'd as `no_running_turn`. That defeats the substrate's whole
  // purpose: a deterministic drain is queued, the message must land
  // in the mailbox rather than be rejected. The route guard now
  // admits whenever `status === 'running' OR drainInProgress`.
  //
  // We construct the window synthetically (set drainInProgress on a
  // ready session) rather than racing the real fixture replay, so the
  // test is deterministic.
  it('accepts POST /pending during the boundary drain window', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001010');
    // Simulate the in-flight-drain state: turn just ended successfully
    // (status flipped to 'ready') but the wrapper is mid-handoff to
    // the next turn (drainInProgress=true). POST /pending must admit.
    s.status = 'ready';
    s.drainInProgress = true;
    const res = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'follow-up during drain window',
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('queued');
    expect(s.mailbox.length).toBe(1);
    expect(s.mailbox[0]!.text).toBe('follow-up during drain window');
  });

  it('still rejects POST /pending when fully idle (status=ready, no drainInProgress)', async () => {
    const app = buildRoutes();
    const s = await bootRunning('00000000-0000-4000-8000-000000001011');
    s.status = 'ready';
    s.drainInProgress = false;
    const res = await postJson(app, `/api/sessions/${s.id}/pending`, {
      text: 'hi',
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('no_running_turn');
  });
});
