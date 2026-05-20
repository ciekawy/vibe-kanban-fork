// VIB-197 — registry endpoint + parser unit tests. Covers the
// happy path (registry returns shape with installed/supported/models),
// the unknown-binary path (probe falls back without hanging), and
// the route's `executor_not_supported` rejection for codex/opencode.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRoutes } from '../server/routes.ts';
import { _resetForTest } from '../server/sessions.ts';
import {
  __executorRegistryTestOnly,
  isSupportedExecutor,
  listExecutors,
  SUPPORTED_EXECUTORS,
} from '../server/executor-registry.ts';

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'agent-shell-exec-'));
  process.env.AGENT_SHELL_SESSION_DIR = join(tmpDir, '.sessions');
  __executorRegistryTestOnly.resetCaches();
});

afterEach(() => {
  _resetForTest();
  delete process.env.AGENT_SHELL_SESSION_DIR;
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('executor registry', () => {
  it('SUPPORTED_EXECUTORS only contains the dispatchable adapters', () => {
    expect([...SUPPORTED_EXECUTORS].sort()).toEqual(['agy', 'claude']);
  });

  it('isSupportedExecutor accepts claude / agy, rejects unsupported', () => {
    expect(isSupportedExecutor('claude')).toBe(true);
    expect(isSupportedExecutor('agy')).toBe(true);
    expect(isSupportedExecutor('codex')).toBe(false);
    expect(isSupportedExecutor('opencode')).toBe(false);
    expect(isSupportedExecutor(undefined)).toBe(false);
    expect(isSupportedExecutor('')).toBe(false);
  });

  it('listExecutors returns one row per known executor with required fields', async () => {
    // Force CLAUDE_BIN + AGY binary lookup against names that don't
    // resolve so installed/supported/models matrix is exercised without
    // depending on the host having `claude` / `agy` installed.
    process.env.CLAUDE_BIN = '/does/not/exist/claude';
    const result = await listExecutors();
    delete process.env.CLAUDE_BIN;
    expect(result.length).toBe(4);
    const names = result.map((r) => r.name).sort();
    expect(names).toEqual(['agy', 'claude', 'codex', 'opencode']);
    // Shape contract: every row carries the required fields.
    for (const r of result) {
      expect(typeof r.name).toBe('string');
      expect(typeof r.label).toBe('string');
      expect(typeof r.installed).toBe('boolean');
      expect(typeof r.supported).toBe('boolean');
      expect(Array.isArray(r.models)).toBe(true);
    }
    // claude always returns a non-empty fallback model list even when
    // the binary is missing (the picker doesn't render an empty
    // dropdown for a supported executor).
    const claude = result.find((r) => r.name === 'claude');
    expect(claude?.supported).toBe(true);
    expect((claude?.models ?? []).length).toBeGreaterThan(0);
    // codex + opencode are detected-but-unsupported v1.
    const codex = result.find((r) => r.name === 'codex');
    expect(codex?.supported).toBe(false);
    const opencode = result.find((r) => r.name === 'opencode');
    expect(opencode?.supported).toBe(false);
  });
});

describe('GET /api/executors', () => {
  it('returns { executors: [...] } shape', async () => {
    process.env.CLAUDE_BIN = '/does/not/exist/claude';
    const app = buildRoutes();
    const res = await app.fetch(new Request('http://t/api/executors'));
    delete process.env.CLAUDE_BIN;
    expect(res.status).toBe(200);
    const body = (await res.json()) as { executors: unknown[] };
    expect(Array.isArray(body.executors)).toBe(true);
    expect(body.executors.length).toBe(4);
  });
});

describe('POST /api/sessions { executor }', () => {
  it('rejects an unsupported executor with 400 executor_not_supported', async () => {
    const app = buildRoutes();
    const res = await app.fetch(
      new Request('http://t/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: tmpDir, executor: 'codex' }),
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; executor: string };
    expect(body.error).toBe('executor_not_supported');
    expect(body.executor).toBe('codex');
  });

  it('accepts a supported executor and pins it on the session', async () => {
    const app = buildRoutes();
    const res = await app.fetch(
      new Request('http://t/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: tmpDir, executor: 'agy' }),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      session_id: string;
      executor: string;
    };
    expect(body.executor).toBe('agy');
  });

  it('falls back to env when executor field is absent', async () => {
    process.env.AGENT_SHELL_EXECUTOR = 'agy';
    const app = buildRoutes();
    const res = await app.fetch(
      new Request('http://t/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: tmpDir }),
      }),
    );
    delete process.env.AGENT_SHELL_EXECUTOR;
    expect(res.status).toBe(201);
    const body = (await res.json()) as { executor: string };
    expect(body.executor).toBe('agy');
  });

  it('defaults to claude when neither body nor env sets the executor', async () => {
    const app = buildRoutes();
    const res = await app.fetch(
      new Request('http://t/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: tmpDir }),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { executor: string };
    expect(body.executor).toBe('claude');
  });
});
