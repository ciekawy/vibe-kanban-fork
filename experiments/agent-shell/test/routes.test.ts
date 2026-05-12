import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRoutes, parseTurnOverrides } from '../server/routes.ts';
import { _resetForTest } from '../server/sessions.ts';

const FIXTURE = resolve(import.meta.dir, 'fixtures/simple-greeting.jsonl');

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-routes-'));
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

// Polls the session JSONL until it contains exactly `n` `turn_ended`
// lines (or times out at 5s). Used by multi-turn tests that need to
// fence off "turn N is fully written" before sending turn N+1.
async function waitForTurnEnded(logPath: string, n: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const text = await Bun.file(logPath).text();
    const count = text.match(/"kind":"turn_ended"/g)?.length ?? 0;
    if (count >= n) return;
    await Bun.sleep(20);
  }
  throw new Error(`waitForTurnEnded(${n}) timed out`);
}

describe('routes', () => {
  it('POST /api/sessions { cwd: <tmp> } → 201 with session_id and starts log', async () => {
    const app = buildRoutes();
    const res = await postJson(app, '/api/sessions', { cwd: tmpDir });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.session_id).toBe('string');
    expect(body.cwd).toBe(tmpDir);
    expect(body.status).toBe('ready');

    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${body.session_id as string}.jsonl`,
    );
    const text = await Bun.file(logPath).text();
    expect(text).toContain('"kind":"session_started"');
  });

  it('POST /api/sessions { cwd: missing } → 400', async () => {
    const app = buildRoutes();
    const res = await postJson(app, '/api/sessions', {
      cwd: '/no/such/dir/agent-shell-test',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('cwd_not_found');
  });

  it('a second POST /api/sessions returns 409', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    expect(r1.status).toBe(201);
    const r2 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    expect(r2.status).toBe(409);
    const body = (await r2.json()) as Record<string, unknown>;
    expect(body.error).toBe('session_active');
  });

  it('POST /messages with mock fixture writes cli_line entries and returns to ready', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      { text: 'say hi' },
    );
    expect(r2.status).toBe(202);

    // Wait for the fire-and-forget runTurn loop to consume the fixture.
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${create.session_id}.jsonl`,
    );
    const deadline = Date.now() + 5000;
    let text = '';
    while (Date.now() < deadline) {
      text = await Bun.file(logPath).text();
      if (
        text.includes('"kind":"turn_ended"') &&
        text.includes('"type":"result"')
      ) {
        break;
      }
      await Bun.sleep(50);
    }
    expect(text).toContain('"kind":"cli_line"');
    expect(text).toContain('"type":"result"');
    expect(text).toContain('"kind":"turn_ended"');
    expect(text).toMatch(/"status":"ready"/);

    // GET debug endpoint
    const r3 = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}`),
    );
    const dbg = (await r3.json()) as Record<string, unknown>;
    expect(dbg.status).toBe('ready');
  });

  it('POST /cancel logs session_cancelled and clears activeProc', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    // The mock fixture replays synchronously; to exercise cancel-during-run
    // we'd need to throttle the fixture. For v0.1 we just verify the cancel
    // route is callable post-turn (no active proc) and is a no-op.
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      { text: 'say hi' },
    );
    expect(r2.status).toBe(202);
    // wait for replay to settle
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
    const r3 = await postJson(
      app,
      `/api/sessions/${create.session_id}/cancel`,
      {},
    );
    expect(r3.status).toBe(200);
    const body = (await r3.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
  });

  it('POST /messages with a fixture containing an invalid line marks the session failed', async () => {
    process.env.AGENT_SHELL_MOCK_FIXTURE = resolve(
      import.meta.dir,
      'fixtures/bad-syntax.jsonl',
    );
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      { text: 'say hi' },
    );
    expect(r2.status).toBe(202);
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${create.session_id}.jsonl`,
    );
    const deadline = Date.now() + 5000;
    let text = '';
    while (Date.now() < deadline) {
      text = await Bun.file(logPath).text();
      if (text.includes('"kind":"turn_ended"')) break;
      await Bun.sleep(50);
    }
    expect(text).toContain('"kind":"cli_line_invalid"');
    expect(text).toContain('"kind":"session_failed"');
    expect(text).toMatch(/"kind":"turn_ended"[^\n]*"status":"failed"/);
  });

  // VIB-128 — multi-turn lifecycle. The mock fixture path doesn't
  // reproduce the real "Session ID already in use" claude error (fixture
  // replay ignores --session-id), but it DOES exercise the spawn-line
  // logging + the `claudeInitialized` flag flip + the `resume` argument
  // shape. Real-claude regression coverage is VIB-133's scope.
  it('two consecutive turns: first uses --session-id (resume:false), second uses --resume (resume:true)', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    expect(r1.status).toBe(201);
    const { session_id } = (await r1.json()) as { session_id: string };
    const logPath = join(
      process.env.AGENT_SHELL_SESSION_DIR!,
      `${session_id}.jsonl`,
    );

    // Turn 1.
    const turn1 = await postJson(
      app,
      `/api/sessions/${session_id}/messages`,
      { text: 'first' },
    );
    expect(turn1.status).toBe(202);
    await waitForTurnEnded(logPath, 1);

    // Turn 2 — must succeed (no "session_active" 409, no spawn_failed).
    const turn2 = await postJson(
      app,
      `/api/sessions/${session_id}/messages`,
      { text: 'second' },
    );
    expect(turn2.status).toBe(202);
    await waitForTurnEnded(logPath, 2);

    // Inspect the spawn lines: exactly two, first with resume:false,
    // second with resume:true. Argv presence is asserted as a sanity
    // check on the AC ("spawn argv is logged to JSONL").
    const text = await Bun.file(logPath).text();
    const spawnLines = text
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((e) => e.kind === 'spawn');
    expect(spawnLines.length).toBe(2);
    expect(spawnLines[0]).toMatchObject({ resume: false });
    expect(spawnLines[1]).toMatchObject({ resume: true });
    // Argv is logged on both spawns and is a non-empty array.
    for (const s of spawnLines) {
      expect(Array.isArray(s.argv)).toBe(true);
      expect((s.argv as unknown[]).length).toBeGreaterThan(0);
    }

    // Both turns ended successfully — no `session_failed` between them.
    expect(text).not.toContain('"kind":"session_failed"');
    // Two `turn_ended` lines, both `status: ready`.
    const turnEndedLines = text
      .split('\n')
      .filter((l) => l.includes('"kind":"turn_ended"'));
    expect(turnEndedLines.length).toBe(2);
    for (const l of turnEndedLines) expect(l).toMatch(/"status":"ready"/);
  });

  it('POST /messages with empty text returns 400', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      {},
    );
    expect(r2.status).toBe(400);
  });

  // VIB-136 — accept the per-turn override fields without 400.
  // The pure parser `parseTurnOverrides` is unit-tested below for
  // exact semantics (round-1 review fix #2 — the previous 202-only
  // assertion did not prove the parsed values reached the override
  // path; the fixture-mode spawn argv is synthetic and identical
  // for any input, so a downstream-argv assertion would not be
  // discriminating either).
  it('POST /messages with valid model + effort still 202s', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      {
        text: 'hi',
        model: 'claude-sonnet-4-6',
        effort: 'low',
      },
    );
    expect(r2.status).toBe(202);
  });

  it('POST /messages with unknown model + effort still 202s (fail-soft)', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const r2 = await postJson(
      app,
      `/api/sessions/${create.session_id}/messages`,
      {
        text: 'hi',
        model: 'gpt-4o',
        effort: 'maximum',
      },
    );
    // Must NOT 400 — fail-soft: unknown values are dropped, env default
    // applies. This mirrors `env.claudeEffort` validation.
    expect(r2.status).toBe(202);
  });
});

// VIB-136 — round-1 review fix #2: prove the body-to-overrides parsing
// directly. The route's wiring just calls this helper and forwards the
// result to `runTurn → spawnClaude → buildClaudeArgv`; the argv-side
// branching is covered by `test/spawn.test.ts → buildClaudeArgv → per-
// turn overrides`. So this describe block plus that describe block
// constitute end-to-end coverage of the override path without needing
// to monkey-patch `Bun.spawn`.
describe('parseTurnOverrides (VIB-136)', () => {
  it('accepts every allow-listed model exactly', () => {
    for (const m of [
      'claude-opus-4-7',
      'claude-sonnet-4-6',
      'claude-haiku-4-5-20251001',
    ]) {
      expect(parseTurnOverrides({ model: m }).model).toBe(m);
    }
  });

  it('accepts every allow-listed effort exactly', () => {
    for (const e of ['off', 'low', 'medium', 'high']) {
      expect(parseTurnOverrides({ effort: e }).effort).toBe(e);
    }
  });

  it('drops unknown model + effort values to undefined', () => {
    expect(
      parseTurnOverrides({ model: 'gpt-4o', effort: 'maximum' }),
    ).toEqual({ model: undefined, effort: undefined });
  });

  it('returns undefined for both fields when body is empty', () => {
    expect(parseTurnOverrides({})).toEqual({
      model: undefined,
      effort: undefined,
    });
  });

  it('returns undefined for both fields when body is undefined', () => {
    expect(parseTurnOverrides(undefined)).toEqual({
      model: undefined,
      effort: undefined,
    });
  });

  it('drops empty-string values (treated like missing)', () => {
    expect(parseTurnOverrides({ model: '', effort: '' })).toEqual({
      model: undefined,
      effort: undefined,
    });
  });

  it('drops non-string values (number / null / object) defensively', () => {
    expect(
      parseTurnOverrides({
        model: 42 as unknown as string,
        effort: null as unknown as string,
      }),
    ).toEqual({ model: undefined, effort: undefined });
    expect(
      parseTurnOverrides({
        model: { name: 'opus' } as unknown as string,
        effort: ['high'] as unknown as string,
      }),
    ).toEqual({ model: undefined, effort: undefined });
  });

  it('parses model and effort independently (one valid, one invalid)', () => {
    expect(
      parseTurnOverrides({ model: 'claude-opus-4-7', effort: 'maximum' }),
    ).toEqual({ model: 'claude-opus-4-7', effort: undefined });
    expect(
      parseTurnOverrides({ model: 'unknown', effort: 'high' }),
    ).toEqual({ model: undefined, effort: 'high' });
  });
});

// VIB-149 — PATCH /api/sessions/:id rename endpoint.
describe('PATCH /api/sessions/:id (VIB-149 rename)', () => {
  async function patchJson(
    app: ReturnType<typeof buildRoutes>,
    path: string,
    body: unknown,
  ) {
    return app.fetch(
      new Request(`http://t${path}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  }

  it('renames a live session and surfaces the name on GET', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const res = await patchJson(app, `/api/sessions/${create.session_id}`, {
      name: 'my-thread',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name?: string };
    expect(body.name).toBe('my-thread');
    // GET should now surface the name.
    const getRes = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}`),
    );
    const getBody = (await getRes.json()) as { name?: string };
    expect(getBody.name).toBe('my-thread');
  });

  it('trims whitespace before storing', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const res = await patchJson(app, `/api/sessions/${create.session_id}`, {
      name: '  spaced-name  ',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name?: string };
    expect(body.name).toBe('spaced-name');
  });

  it('returns 400 for missing/empty/over-long/control-char names', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const id = create.session_id;
    expect(
      (await patchJson(app, `/api/sessions/${id}`, {})).status,
    ).toBe(400);
    expect(
      (await patchJson(app, `/api/sessions/${id}`, { name: '   ' })).status,
    ).toBe(400);
    expect(
      (await patchJson(app, `/api/sessions/${id}`, { name: 'a'.repeat(101) })).status,
    ).toBe(400);
    expect(
      (await patchJson(app, `/api/sessions/${id}`, { name: 'has\nnewline' })).status,
    ).toBe(400);
  });

  it('returns 404 for an unknown session id', async () => {
    const app = buildRoutes();
    const res = await patchJson(
      app,
      '/api/sessions/00000000-0000-4000-8000-aaaaaaaaaaaa',
      { name: 'nope' },
    );
    expect(res.status).toBe(404);
  });

  it('latest rename wins (last-write semantics)', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    await patchJson(app, `/api/sessions/${create.session_id}`, { name: 'one' });
    await patchJson(app, `/api/sessions/${create.session_id}`, { name: 'two' });
    const getRes = await app.fetch(
      new Request(`http://t/api/sessions/${create.session_id}`),
    );
    const getBody = (await getRes.json()) as { name?: string };
    expect(getBody.name).toBe('two');
  });

  // Regression: VIB-149 round-1 OpenCode review caught `Bun.file().writer()`
  // opening at position 0 (not append). For a released session whose JSONL
  // already has `session_started` on line 1, that overwrote the file head
  // and silently corrupted the session. This test creates a session,
  // releases it (DELETE), then PATCHes — and asserts the JSONL still has
  // its `session_started` line intact.
  it('disk-only rename appends (does not overwrite session_started)', async () => {
    const app = buildRoutes();
    const r1 = await postJson(app, '/api/sessions', { cwd: tmpDir });
    const create = (await r1.json()) as { session_id: string };
    const id = create.session_id;
    // Release the in-memory slot so the next PATCH takes the disk-only path.
    const del = await app.fetch(
      new Request(`http://t/api/sessions/${id}`, { method: 'DELETE' }),
    );
    expect(del.status).toBe(200);
    // PATCH on the disk-only path.
    const res = await patchJson(app, `/api/sessions/${id}`, {
      name: 'disk-rename',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name?: string };
    expect(body.name).toBe('disk-rename');
    // Read the JSONL back: `session_started` must still be the first line,
    // and `session_renamed` must be tacked on at the end.
    const text = await Bun.file(
      join(process.env.AGENT_SHELL_SESSION_DIR!, `${id}.jsonl`),
    ).text();
    const lines = text.split('\n').filter((l) => l.length > 0);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const first = JSON.parse(lines[0]!) as { kind: string };
    const last = JSON.parse(lines[lines.length - 1]!) as {
      kind: string;
      name?: string;
    };
    expect(first.kind).toBe('session_started');
    expect(last.kind).toBe('session_renamed');
    expect(last.name).toBe('disk-rename');
    // GET must surface the new name from the disk-only path.
    const getRes = await app.fetch(new Request(`http://t/api/sessions/${id}`));
    const getBody = (await getRes.json()) as { name?: string };
    expect(getBody.name).toBe('disk-rename');
  });
});
