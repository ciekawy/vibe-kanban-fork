// VIB-119 — `GET /api/sessions` lists session summaries derived from the
// JSONL files in `AGENT_SHELL_SESSION_DIR`. We seed a temp dir with a
// handful of fixture files (varying timestamps, turn counts, terminal
// states) and assert ordering + projected fields.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRoutes } from '../server/routes.ts';
import { _resetForTest, acquire } from '../server/sessions.ts';

let tmpDir: string;
let sessionDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-list-'));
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

function writeFixture(id: string, lines: JsonlLine[]): void {
  const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  writeFileSync(join(sessionDir, `${id}.jsonl`), text);
}

async function getJson(
  app: ReturnType<typeof buildRoutes>,
  path: string,
): Promise<{ status: number; body: unknown }> {
  const res = await app.fetch(new Request(`http://t${path}`));
  return { status: res.status, body: await res.json() };
}

// Stable UUIDs so tests can refer to specific sessions by id.
const ID_OLD = '11111111-1111-4111-8111-111111111111';
const ID_MID = '22222222-2222-4222-8222-222222222222';
const ID_NEW = '33333333-3333-4333-8333-333333333333';

describe('GET /api/sessions', () => {
  it('returns [] when the session dir does not exist', async () => {
    process.env.AGENT_SHELL_SESSION_DIR = join(tmpDir, 'nope-not-here');
    const app = buildRoutes();
    const { status, body } = await getJson(app, '/api/sessions');
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it('returns [] when the session dir is empty', async () => {
    const app = buildRoutes();
    const { status, body } = await getJson(app, '/api/sessions');
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it('summarizes each .jsonl, sorts by last_active_at desc', async () => {
    // ID_OLD: started long ago, one successful turn.
    writeFixture(ID_OLD, [
      { t: 1_000, kind: 'session_started', id: ID_OLD, cwd: '/repo-old' },
      { t: 1_500, kind: 'turn_started', runId: 'turn-1' },
      { t: 1_800, kind: 'turn_ended', runId: 'turn-1', status: 'ready' },
      {
        t: 1_801,
        kind: 'turn_summary',
        runId: 'turn-1',
        had_thinking: false,
        had_tool_calls: false,
        output_text_chars: 12,
      },
    ]);
    // ID_MID: started later, 2 turns, last one failed.
    writeFixture(ID_MID, [
      { t: 5_000, kind: 'session_started', id: ID_MID, cwd: '/repo-mid' },
      { t: 5_500, kind: 'turn_ended', runId: 'turn-1', status: 'ready' },
      { t: 5_501, kind: 'turn_summary', runId: 'turn-1' },
      { t: 6_000, kind: 'turn_ended', runId: 'turn-2', status: 'failed' },
      { t: 6_001, kind: 'turn_summary', runId: 'turn-2' },
    ]);
    // ID_NEW: most recent, no turns yet.
    writeFixture(ID_NEW, [
      { t: 9_000, kind: 'session_started', id: ID_NEW, cwd: '/repo-new' },
    ]);

    const app = buildRoutes();
    const { status, body } = await getJson(app, '/api/sessions');
    expect(status).toBe(200);

    const list = body as Array<Record<string, unknown>>;
    expect(list.map((s) => s.id)).toEqual([ID_NEW, ID_MID, ID_OLD]);
    // Field projection on the newest entry. `source: 'native'` was added
    // in VIB-137 alongside the optional `source: 'vk'` import path.
    expect(list[0]).toEqual({
      id: ID_NEW,
      cwd: '/repo-new',
      // VIB-197 — legacy fixtures omit `session_started.executor`; the
      // summarizer defaults to `'claude'` for backwards compat.
      executor: 'claude',
      started_at: 9_000,
      last_active_at: 9_000,
      turn_count: 0,
      status: 'ready',
      source: 'native',
    });
    // ID_MID: turn_count includes BOTH summaries; status reflects the
    // most-recent `turn_ended.status` (the second turn — failed).
    expect(list[1]).toMatchObject({
      id: ID_MID,
      cwd: '/repo-mid',
      turn_count: 2,
      status: 'failed',
    });
    // ID_OLD: 1 turn, ready terminal.
    expect(list[2]).toMatchObject({
      id: ID_OLD,
      turn_count: 1,
      status: 'ready',
    });
  });

  it('honors ?limit=N and ?offset=N pagination', async () => {
    writeFixture(ID_OLD, [
      { t: 1_000, kind: 'session_started', id: ID_OLD, cwd: '/a' },
    ]);
    writeFixture(ID_MID, [
      { t: 5_000, kind: 'session_started', id: ID_MID, cwd: '/b' },
    ]);
    writeFixture(ID_NEW, [
      { t: 9_000, kind: 'session_started', id: ID_NEW, cwd: '/c' },
    ]);
    const app = buildRoutes();

    // limit=1, offset=0 → newest only.
    {
      const { body } = await getJson(app, '/api/sessions?limit=1');
      const list = body as Array<{ id: string }>;
      expect(list.map((s) => s.id)).toEqual([ID_NEW]);
    }
    // limit=1, offset=1 → middle.
    {
      const { body } = await getJson(app, '/api/sessions?limit=1&offset=1');
      const list = body as Array<{ id: string }>;
      expect(list.map((s) => s.id)).toEqual([ID_MID]);
    }
    // offset past end → [].
    {
      const { body } = await getJson(app, '/api/sessions?offset=99');
      expect(body).toEqual([]);
    }
    // Invalid params fall back to defaults (don't crash).
    {
      const { body } = await getJson(
        app,
        '/api/sessions?limit=-3&offset=NaN',
      );
      const list = body as Array<unknown>;
      expect(list.length).toBe(3);
    }
    // Limit cap (MAX_LIST_LIMIT=200): asking for 1000 still works, just
    // returns up to 200 — here we only have 3 to return either way.
    {
      const { body } = await getJson(app, '/api/sessions?limit=1000');
      const list = body as Array<unknown>;
      expect(list.length).toBe(3);
    }
  });

  it('overrides status + last_active_at for the active in-memory session', async () => {
    // Disk says ID_NEW is just session_started (no turns); in-memory says
    // it's currently running with a fresher timestamp. The list endpoint
    // must reflect the live state, not the (older) disk state.
    writeFixture(ID_NEW, [
      { t: 1_000, kind: 'session_started', id: ID_NEW, cwd: '/repo-active' },
    ]);
    // Stub a minimal SessionLog so `acquire` accepts it. The route only
    // reads disk, but `peek()` needs to return *some* session.
    const stubLog = {
      path: join(sessionDir, `${ID_NEW}.jsonl`),
      append: async () => {},
      close: async () => {},
    };
    const probe = acquire({ id: ID_NEW, cwd: '/repo-active', log: stubLog });
    expect(probe.kind).toBe('acquired');
    if (probe.kind !== 'acquired') return;
    probe.session.status = 'running';
    probe.session.lastActivityAt = 99_999;

    const app = buildRoutes();
    const { body } = await getJson(app, '/api/sessions');
    const list = body as Array<{
      id: string;
      status: string;
      last_active_at: number;
    }>;
    const row = list.find((s) => s.id === ID_NEW);
    expect(row).toBeDefined();
    expect(row?.status).toBe('running');
    expect(row?.last_active_at).toBe(99_999);
  });

  it('marks released sessions as status: "released"', async () => {
    writeFixture(ID_OLD, [
      { t: 1_000, kind: 'session_started', id: ID_OLD, cwd: '/repo' },
      { t: 1_500, kind: 'turn_ended', runId: 'turn-1', status: 'ready' },
      { t: 1_501, kind: 'turn_summary', runId: 'turn-1' },
      { t: 2_000, kind: 'session_released' },
    ]);
    const app = buildRoutes();
    const { body } = await getJson(app, '/api/sessions');
    const list = body as Array<{ id: string; status: string }>;
    expect(list[0]).toMatchObject({ id: ID_OLD, status: 'released' });
  });

  it('skips files without a session_started line and tolerates malformed lines', async () => {
    // Garbage file (no session_started) → skipped silently.
    writeFileSync(
      join(sessionDir, 'garbage.jsonl'),
      '{"kind":"turn_started"}\nnot-json\n',
    );
    // Valid file with a junk line in the middle → tolerated; summary still
    // produced.
    const valid = ID_MID;
    writeFileSync(
      join(sessionDir, `${valid}.jsonl`),
      [
        JSON.stringify({ t: 1_000, kind: 'session_started', id: valid, cwd: '/x' }),
        '{ this is not json',
        JSON.stringify({
          t: 2_000,
          kind: 'turn_summary',
          runId: 'turn-1',
        }),
      ].join('\n') + '\n',
    );
    // Non-jsonl file → skipped (filename filter).
    writeFileSync(join(sessionDir, 'README.md'), 'ignored\n');

    const app = buildRoutes();
    const { status, body } = await getJson(app, '/api/sessions');
    expect(status).toBe(200);
    const list = body as Array<{ id: string; turn_count: number }>;
    expect(list.length).toBe(1);
    expect(list[0]).toMatchObject({ id: valid, turn_count: 1 });
  });
});
