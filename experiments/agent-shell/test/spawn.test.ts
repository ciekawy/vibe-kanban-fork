import { afterEach, describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import { spawnClaude } from '../server/spawn.ts';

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
