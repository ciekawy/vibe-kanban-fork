import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLog } from '../server/log.ts';
import {
  IDLE_TIMEOUT_MS,
  _resetForTest,
  acquire,
  idleSweep,
  peek,
} from '../server/sessions.ts';

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-sessions-'));
  process.env.AGENT_SHELL_SESSION_DIR = join(tmpDir, '.sessions');
});

afterEach(() => {
  _resetForTest();
  delete process.env.AGENT_SHELL_SESSION_DIR;
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('sessions', () => {
  it('idleSweep removes a session past the idle timeout', async () => {
    const log = await openLog('00000000-0000-4000-8000-000000000abc');
    const r = acquire({
      cwd: tmpDir,
      id: '00000000-0000-4000-8000-000000000abc',
      log,
    });
    expect(r.kind).toBe('acquired');
    if (r.kind !== 'acquired') return;
    expect(peek()?.id).toBe(r.session.id);

    // Sweep with `now` advanced past the threshold.
    await idleSweep(r.session.lastActivityAt + IDLE_TIMEOUT_MS + 1);
    expect(peek()).toBeUndefined();
  });

  it('idleSweep is a no-op if the session is still running', async () => {
    const log = await openLog('00000000-0000-4000-8000-000000000def');
    const r = acquire({
      cwd: tmpDir,
      id: '00000000-0000-4000-8000-000000000def',
      log,
    });
    if (r.kind !== 'acquired') throw new Error('acquire failed');
    r.session.status = 'running';
    await idleSweep(r.session.lastActivityAt + IDLE_TIMEOUT_MS + 1);
    expect(peek()?.id).toBe(r.session.id);
  });

  it('acquire returns conflict if a session already exists', async () => {
    const log1 = await openLog('00000000-0000-4000-8000-000000000111');
    const r1 = acquire({
      cwd: tmpDir,
      id: '00000000-0000-4000-8000-000000000111',
      log: log1,
    });
    expect(r1.kind).toBe('acquired');
    const log2 = await openLog('00000000-0000-4000-8000-000000000222');
    const r2 = acquire({
      cwd: tmpDir,
      id: '00000000-0000-4000-8000-000000000222',
      log: log2,
    });
    expect(r2.kind).toBe('conflict');
  });
});
