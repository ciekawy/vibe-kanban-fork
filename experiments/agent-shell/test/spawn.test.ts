import { afterEach, describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import { buildClaudeArgv, spawnClaude } from '../server/spawn.ts';

const FIXTURE = resolve(import.meta.dir, 'fixtures/text-thinking-tool.jsonl');
const FIXTURE_LINES = 17; // verified line count of text-thinking-tool.jsonl

afterEach(() => {
  delete process.env.AGENT_SHELL_MOCK_FIXTURE;
  delete process.env.AGENT_SHELL_MOCK_DELAY_MS;
});

async function consume(handle: ReturnType<typeof spawnClaude>): Promise<{
  bytes: number;
  lines: number;
  elapsedMs: number;
}> {
  const t0 = Date.now();
  let bytes = 0;
  let lines = 0;
  for await (const chunk of handle.stdout) {
    bytes += chunk.byteLength;
    for (const b of chunk) if (b === 0x0a) lines += 1;
  }
  await handle.exited;
  return { bytes, lines, elapsedMs: Date.now() - t0 };
}

describe('spawnFromFixture (AGENT_SHELL_MOCK_DELAY_MS)', () => {
  it('default delay 0 emits the whole fixture promptly', async () => {
    process.env.AGENT_SHELL_MOCK_FIXTURE = FIXTURE;
    const handle = spawnClaude({ cwd: '/tmp', prompt: 'irrelevant' });
    const { lines, elapsedMs } = await consume(handle);
    expect(lines).toBe(FIXTURE_LINES);
    // Single-chunk fast path should be sub-100ms even on slow machines.
    expect(elapsedMs).toBeLessThan(500);
  });

  it('positive delay paces lines and total elapsed scales with it', async () => {
    process.env.AGENT_SHELL_MOCK_FIXTURE = FIXTURE;
    process.env.AGENT_SHELL_MOCK_DELAY_MS = '20';
    const handle = spawnClaude({ cwd: '/tmp', prompt: 'irrelevant' });
    const { lines, elapsedMs } = await consume(handle);
    expect(lines).toBe(FIXTURE_LINES);
    // (FIXTURE_LINES - 1) sleeps of 20ms ≥ 320ms; allow generous slack.
    expect(elapsedMs).toBeGreaterThanOrEqual(280);
  });

  // VIB-128 — argv branching is the core fix. Pure-function tests so we
  // don't have to spawn the real claude binary (flaky in CI without auth).
  describe('buildClaudeArgv', () => {
    afterEach(() => {
      delete process.env.CLAUDE_MODEL;
      delete process.env.CLAUDE_EFFORT;
    });

    it('first spawn (resume=false) uses --session-id <id>', () => {
      const argv = buildClaudeArgv({
        cwd: '/tmp',
        prompt: 'irrelevant',
        sessionId: 'abc-123',
        resume: false,
      });
      expect(argv).toContain('--session-id');
      expect(argv).toContain('abc-123');
      expect(argv).not.toContain('--resume');
      // The flag pair is in order.
      const idIdx = argv.indexOf('--session-id');
      expect(argv[idIdx + 1]).toBe('abc-123');
    });

    it('second-and-later spawn (resume=true) uses --resume <id>, NOT --session-id', () => {
      const argv = buildClaudeArgv({
        cwd: '/tmp',
        prompt: 'irrelevant',
        sessionId: 'abc-123',
        resume: true,
      });
      expect(argv).toContain('--resume');
      expect(argv).toContain('abc-123');
      // CRITICAL — must NOT pass --session-id, that's exactly the
      // "Session ID already in use" trigger this fix is removing.
      expect(argv).not.toContain('--session-id');
      const idIdx = argv.indexOf('--resume');
      expect(argv[idIdx + 1]).toBe('abc-123');
    });

    it('resume defaults to first-spawn semantics when omitted', () => {
      const argv = buildClaudeArgv({
        cwd: '/tmp',
        prompt: 'irrelevant',
        sessionId: 'abc-123',
      });
      expect(argv).toContain('--session-id');
      expect(argv).not.toContain('--resume');
    });

    it('omits both flags when no sessionId is provided', () => {
      const argv = buildClaudeArgv({
        cwd: '/tmp',
        prompt: 'irrelevant',
      });
      expect(argv).not.toContain('--session-id');
      expect(argv).not.toContain('--resume');
    });

    // VIB-134 — focused regression: CLAUDE_EFFORT=high must propagate as
    // an adjacent `--effort high` pair in argv. Bug surface was every
    // turn_summary showing `had_thinking: false` despite `CLAUDE_EFFORT`
    // being set in the server env; this test pins down the argv shape
    // independently of the broader base-flags assertion below so a
    // regression in the effort getter alone fails this specific test.
    it('VIB-134: CLAUDE_EFFORT=high produces adjacent --effort high in argv', () => {
      process.env.CLAUDE_EFFORT = 'high';
      const argv = buildClaudeArgv({ cwd: '/tmp', prompt: 'p' });
      const idx = argv.indexOf('--effort');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(argv[idx + 1]).toBe('high');
    });

    it('VIB-134: unset CLAUDE_EFFORT omits --effort entirely', () => {
      delete process.env.CLAUDE_EFFORT;
      const argv = buildClaudeArgv({ cwd: '/tmp', prompt: 'p' });
      expect(argv).not.toContain('--effort');
    });

    it('keeps base flags + model + effort regardless of resume mode', () => {
      process.env.CLAUDE_MODEL = 'sonnet';
      process.env.CLAUDE_EFFORT = 'high';
      const fresh = buildClaudeArgv({
        cwd: '/tmp',
        prompt: 'p',
        sessionId: 'id',
        resume: false,
      });
      const resumed = buildClaudeArgv({
        cwd: '/tmp',
        prompt: 'p',
        sessionId: 'id',
        resume: true,
      });
      for (const argv of [fresh, resumed]) {
        expect(argv).toContain('--print');
        expect(argv).toContain('--output-format=stream-json');
        expect(argv).toContain('--input-format=stream-json');
        expect(argv).toContain('--include-partial-messages');
        expect(argv).toContain('--dangerously-skip-permissions');
        expect(argv).toContain('--model');
        expect(argv).toContain('sonnet');
        expect(argv).toContain('--effort');
        expect(argv).toContain('high');
      }
    });

    // VIB-136 — per-turn overrides for `--model` / `--effort` from the
    // banner selectors. The argv builder must prefer `opts.model`/
    // `opts.effort` over the corresponding env, and `effort: 'off'`
    // must drop the flag entirely even when `CLAUDE_EFFORT` is set.
    describe('per-turn model / effort overrides (VIB-136)', () => {
      it('opts.model overrides CLAUDE_MODEL', () => {
        process.env.CLAUDE_MODEL = 'sonnet';
        const argv = buildClaudeArgv({
          cwd: '/tmp',
          prompt: 'p',
          model: 'claude-opus-4-7',
        });
        const idx = argv.indexOf('--model');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(argv[idx + 1]).toBe('claude-opus-4-7');
        expect(argv).not.toContain('sonnet');
      });

      it('opts.effort overrides CLAUDE_EFFORT', () => {
        process.env.CLAUDE_EFFORT = 'medium';
        const argv = buildClaudeArgv({
          cwd: '/tmp',
          prompt: 'p',
          effort: 'high',
        });
        const idx = argv.indexOf('--effort');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(argv[idx + 1]).toBe('high');
        expect(argv).not.toContain('medium');
      });

      it("opts.effort = 'off' drops --effort even when CLAUDE_EFFORT is set", () => {
        process.env.CLAUDE_EFFORT = 'high';
        const argv = buildClaudeArgv({
          cwd: '/tmp',
          prompt: 'p',
          effort: 'off',
        });
        expect(argv).not.toContain('--effort');
      });

      it('falls back to env defaults when opts not provided', () => {
        process.env.CLAUDE_MODEL = 'opus';
        process.env.CLAUDE_EFFORT = 'medium';
        const argv = buildClaudeArgv({ cwd: '/tmp', prompt: 'p' });
        const m = argv.indexOf('--model');
        expect(argv[m + 1]).toBe('opus');
        const e = argv.indexOf('--effort');
        expect(argv[e + 1]).toBe('medium');
      });

      it('omits --model when neither opts.model nor env is set', () => {
        const argv = buildClaudeArgv({ cwd: '/tmp', prompt: 'p' });
        expect(argv).not.toContain('--model');
      });
    });
  });

  it('SpawnHandle exposes argv for the fixture path', async () => {
    process.env.AGENT_SHELL_MOCK_FIXTURE = FIXTURE;
    const handle = spawnClaude({
      cwd: '/tmp',
      prompt: 'irrelevant',
      sessionId: 'abc-123',
      resume: true,
    });
    // Fixture mode argv is a synthetic descriptor — the resume/session-id
    // distinction is irrelevant because spawnFromFixture ignores them.
    // We just need *some* meaningful argv on the handle so the
    // route-layer's spawn-line log has a value to record in mocked tests.
    expect(handle.argv.length).toBeGreaterThan(0);
    expect(handle.argv[0]).toBe('<fixture>');
    // Drain to prevent leaked async iteration.
    await consume(handle);
  });

  it('cancel() during paced replay terminates promptly', async () => {
    process.env.AGENT_SHELL_MOCK_FIXTURE = FIXTURE;
    process.env.AGENT_SHELL_MOCK_DELAY_MS = '50';
    const handle = spawnClaude({ cwd: '/tmp', prompt: 'irrelevant' });

    let observedBytes = 0;
    const consumer = (async () => {
      for await (const chunk of handle.stdout) {
        observedBytes += chunk.byteLength;
      }
    })();

    // Let a few lines stream out, then cancel mid-flight.
    await new Promise((r) => setTimeout(r, 120));
    const t0 = Date.now();
    await handle.cancel();
    await consumer;
    await handle.exited;
    const cancelElapsed = Date.now() - t0;

    // Cancel must be near-instant — far less than the time it would take to
    // play out the remaining ~14 lines × 50ms.
    expect(cancelElapsed).toBeLessThan(150);
    // We should have streamed *some* but not all of the fixture.
    expect(observedBytes).toBeGreaterThan(0);
  });
});
