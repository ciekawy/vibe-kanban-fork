// VIB-137 — `AGENT_SHELL_VK_SESSION_DIR`, when set, surfaces VK install
// session JSONLs alongside agent-shell's native sessions in
// `GET /api/sessions`, each tagged with `source: 'native' | 'vk'`. VK
// sessions are read-only: `POST /api/sessions/:id/messages` against a
// VK-resolved id returns 403.
//
// We seed a tmp tree that mimics VK's on-disk layout
// (`<vkDir>/<2-char-prefix>/<session_uuid>/processes/<process_uuid>.jsonl`)
// and a separate native session dir with the agent-shell JSONL shape.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRoutes } from '../server/routes.ts';
import { _resetForTest } from '../server/sessions.ts';

let tmpDir: string;
let nativeDir: string;
let vkDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-vk-'));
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

interface JsonlLine {
  t: number;
  kind: string;
  [k: string]: unknown;
}

function writeNativeFixture(id: string, lines: JsonlLine[]): void {
  const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  writeFileSync(join(nativeDir, `${id}.jsonl`), text);
}

// Mimics VK's writer: `<vkDir>/<sessionId.slice(0,2)>/<sessionId>/processes/<processId>.jsonl`.
// Caller passes `mtimeSec` so we can pin `last_active_at` deterministically
// (the helper hits the `utimes` syscall after the write). One process file
// per call → multiple turns are seeded by calling repeatedly.
function writeVkProcess(
  sessionId: string,
  processId: string,
  body: string,
  mtimeSec: number,
): void {
  const prefix = sessionId.slice(0, 2);
  const dir = join(vkDir, prefix, sessionId, 'processes');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${processId}.jsonl`);
  writeFileSync(path, body);
  utimesSync(path, mtimeSec, mtimeSec);
}

async function getJson(
  app: ReturnType<typeof buildRoutes>,
  path: string,
): Promise<{ status: number; body: unknown }> {
  const res = await app.fetch(new Request(`http://t${path}`));
  return { status: res.status, body: await res.json() };
}

const NATIVE_ID = '11111111-1111-4111-8111-111111111111';
const VK_ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VK_ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('VIB-137 — VK session import', () => {
  it('lists native + VK sessions with source tags when both dirs are populated', async () => {
    writeNativeFixture(NATIVE_ID, [
      { t: 5_000, kind: 'session_started', id: NATIVE_ID, cwd: '/repo' },
      { t: 5_500, kind: 'turn_ended', runId: 'turn-1', status: 'ready' },
      { t: 5_501, kind: 'turn_summary', runId: 'turn-1' },
    ]);
    // Two processes for VK_ID_A → turn_count = 2; freshest mtime = 9_000s.
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 8_000);
    writeVkProcess(VK_ID_A, 'p2', '{"Stdout":"hi"}\n', 9_000);
    // One process for VK_ID_B at an older mtime.
    writeVkProcess(VK_ID_B, 'p1', '{"Stdout":"hi"}\n', 1_000);

    const app = buildRoutes();
    const { status, body } = await getJson(app, '/api/sessions');
    expect(status).toBe(200);

    const list = body as Array<{ id: string; source: string; turn_count: number }>;
    const sources = new Map(list.map((r) => [r.id, r.source]));
    expect(sources.get(NATIVE_ID)).toBe('native');
    expect(sources.get(VK_ID_A)).toBe('vk');
    expect(sources.get(VK_ID_B)).toBe('vk');

    const vkA = list.find((r) => r.id === VK_ID_A);
    expect(vkA?.turn_count).toBe(2);

    // VK_ID_A has the freshest mtime → it's first; native is mid; VK_ID_B
    // is oldest. We don't pin native's exact `last_active_at` (set by the
    // fs at write time) so we only assert the relative VK ordering.
    const vkAIdx = list.findIndex((r) => r.id === VK_ID_A);
    const vkBIdx = list.findIndex((r) => r.id === VK_ID_B);
    expect(vkAIdx).toBeLessThan(vkBIdx);
  });

  it('omits VK sessions when AGENT_SHELL_VK_SESSION_DIR is unset', async () => {
    delete process.env.AGENT_SHELL_VK_SESSION_DIR;
    writeNativeFixture(NATIVE_ID, [
      { t: 5_000, kind: 'session_started', id: NATIVE_ID, cwd: '/repo' },
    ]);
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 9_000);

    const app = buildRoutes();
    const { body } = await getJson(app, '/api/sessions');
    const list = body as Array<{ id: string; source: string }>;
    expect(list.map((r) => r.id)).toEqual([NATIVE_ID]);
    expect(list[0]?.source).toBe('native');
  });

  it('returns [] gracefully when AGENT_SHELL_VK_SESSION_DIR points at a missing dir', async () => {
    process.env.AGENT_SHELL_VK_SESSION_DIR = join(tmpDir, 'nope');
    writeNativeFixture(NATIVE_ID, [
      { t: 5_000, kind: 'session_started', id: NATIVE_ID, cwd: '/repo' },
    ]);

    const app = buildRoutes();
    const { status, body } = await getJson(app, '/api/sessions');
    expect(status).toBe(200);
    const list = body as Array<{ id: string; source: string }>;
    // Native still listed; VK side degrades silently.
    expect(list.find((r) => r.id === NATIVE_ID)?.source).toBe('native');
    expect(list.every((r) => r.source !== 'vk')).toBe(true);
  });

  it('skips VK session shells with no process JSONLs', async () => {
    // Empty `processes/` dir → not surfaced (would be ambiguous in the picker).
    const prefix = VK_ID_A.slice(0, 2);
    mkdirSync(join(vkDir, prefix, VK_ID_A, 'processes'), { recursive: true });

    const app = buildRoutes();
    const { body } = await getJson(app, '/api/sessions');
    const list = body as Array<{ id: string }>;
    expect(list.find((r) => r.id === VK_ID_A)).toBeUndefined();
  });

  it('returns 403 from POST /api/sessions/:id/messages for VK ids', async () => {
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 9_000);

    const app = buildRoutes();
    const res = await app.fetch(
      new Request(`http://t/api/sessions/${VK_ID_A}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'hello' }),
      }),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string; source: string };
    expect(body.error).toBe('session_read_only');
    expect(body.source).toBe('vk');
  });

  it('still returns 404 for ids that match neither native nor VK', async () => {
    const app = buildRoutes();
    const res = await app.fetch(
      new Request(
        `http://t/api/sessions/00000000-0000-4000-8000-000000000000/messages`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'hello' }),
        },
      ),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('session_not_found');
  });

  // CODEX VIB-137 R1 finding 1 (PARTIAL AGREE): the API is single-keyed by
  // `id`. If a uuid existed in BOTH dirs, GET would have returned two rows
  // and POST /messages would have hit the native session — silently
  // breaking the documented `source: 'vk'` read-only contract. We resolve
  // by deduping at the GET layer (native wins). VK probability of collision
  // is astronomical in practice; this is contract hygiene.
  it('dedupes native + VK rows that share the same id (native wins)', async () => {
    writeNativeFixture(VK_ID_A, [
      { t: 5_000, kind: 'session_started', id: VK_ID_A, cwd: '/native-collides' },
      { t: 5_500, kind: 'turn_ended', runId: 'turn-1', status: 'ready' },
      { t: 5_501, kind: 'turn_summary', runId: 'turn-1' },
    ]);
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 9_000);

    const app = buildRoutes();
    const { body } = await getJson(app, '/api/sessions');
    const list = body as Array<{ id: string; source: string; cwd: string }>;
    const matches = list.filter((r) => r.id === VK_ID_A);
    // Exactly one row, and it's the native one.
    expect(matches.length).toBe(1);
    expect(matches[0]?.source).toBe('native');
    expect(matches[0]?.cwd).toBe('/native-collides');
  });

  // CODEX VIB-137 R1 finding 2 (AGREE): `listVkSessions` previously
  // accepted any directory names, so non-hex shards or uppercase variants
  // could have been listed as `source: 'vk'` rows but then 404'd on POST
  // /messages. The shape regex now matches `isVkSessionId`'s.
  it('skips non-hex shard directories when listing VK sessions', async () => {
    // Create a "session" inside a non-hex shard. Should be ignored.
    const garbageShard = 'zz';
    mkdirSync(
      join(vkDir, garbageShard, VK_ID_A, 'processes'),
      { recursive: true },
    );
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 9_000);
    // Also drop a stray non-directory entry at the top level — VK's
    // sessions/ root is clean, but a misconfigured env var pointing one
    // level up would expose `db.v2.sqlite` etc. We don't test that
    // explicitly here (it's filtered by the shard regex anyway).

    const app = buildRoutes();
    const { body } = await getJson(app, '/api/sessions');
    const list = body as Array<{ id: string; source: string }>;
    // The valid shard `aa/<VK_ID_A>` is listed; the garbage `zz` shard
    // (which also happens to contain a `<VK_ID_A>/processes` shell with
    // no JSONLs) is ignored either way. We assert the count: exactly one
    // VK row.
    expect(list.filter((r) => r.source === 'vk').length).toBe(1);
  });

  // VIB-141 — GET /api/sessions/:id must fall through to the VK dir after
  // the env.sessionDir miss; otherwise the picker 404s on every VK row click.
  it('GET /api/sessions/:id resolves a VK id with a vk-shaped payload', async () => {
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 8_000);
    writeVkProcess(VK_ID_A, 'p2', '{"Stdout":"hi"}\n', 9_000);

    const app = buildRoutes();
    const { status, body } = await getJson(app, `/api/sessions/${VK_ID_A}`);
    expect(status).toBe(200);
    const payload = body as Record<string, unknown>;
    expect(payload.session_id).toBe(VK_ID_A);
    expect(payload.status).toBe('released');
    expect(payload.source).toBe('vk');
    expect(payload.currentRunId).toBeNull();
    expect(payload.lastActivityAt).toBe(9_000 * 1000);
    // VK rows don't have a single backing JSONL — the route must NOT
    // expose a misleading `logPath` pointing into env.sessionDir.
    expect(payload.logPath).toBeUndefined();
  });

  it('GET /api/sessions/:id returns 404 for ids that match neither native nor VK', async () => {
    // Seed an unrelated VK session so the dir exists; the requested id is
    // not present in either tree.
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 9_000);
    const unknown = '00000000-0000-4000-8000-000000000000';

    const app = buildRoutes();
    const { status, body } = await getJson(app, `/api/sessions/${unknown}`);
    expect(status).toBe(404);
    expect((body as { error: string }).error).toBe('session_not_found');
  });

  it('GET /api/sessions/:id 404s a VK-shaped id when AGENT_SHELL_VK_SESSION_DIR is unset', async () => {
    // Belt-and-braces: with VK import disabled, a VK-looking id should still
    // 404 (not accidentally hit the VK probe and resolve from a default).
    delete process.env.AGENT_SHELL_VK_SESSION_DIR;
    writeVkProcess(VK_ID_A, 'p1', '{"Stdout":"hi"}\n', 9_000);

    const app = buildRoutes();
    const { status } = await getJson(app, `/api/sessions/${VK_ID_A}`);
    expect(status).toBe(404);
  });

  it('skips session ids that are not lowercase UUIDs', async () => {
    // Uppercase UUID under a lowercase shard — unlikely but not validated
    // before R1; would have shown up in GET but 404'd on POST.
    const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const prefix = upper.slice(0, 2).toLowerCase();
    mkdirSync(join(vkDir, prefix, upper, 'processes'), { recursive: true });
    // Add a process file so the summarize step would have happily
    // surfaced it before the validator landed.
    writeFileSync(
      join(vkDir, prefix, upper, 'processes', 'p1.jsonl'),
      '{"Stdout":"hi"}\n',
    );

    const app = buildRoutes();
    const { body } = await getJson(app, '/api/sessions');
    const list = body as Array<{ id: string; source: string }>;
    expect(list.find((r) => r.id === upper)).toBeUndefined();
  });
});
