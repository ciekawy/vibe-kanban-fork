// VIB-127 smoke test for Bun.serve's `idleTimeout` configuration.
//
// The unit-level `sse.test.ts` exercises the SSE wire via `app.fetch` (no
// real socket) and so is *unaffected* by Bun.serve's idle timer — it would
// pass even when the bug was live. This file spins up a real `Bun.serve`
// with the same config knob production uses (`idleTimeout: 0`), opens an
// SSE channel, holds it idle longer than the default 10s, and asserts the
// connection survived. A regression that drops `idleTimeout: 0` from
// `server/main.ts` would reproduce the original bug here.

import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

const IDLE_MS = 15_500;
const TEST_TIMEOUT_MS = 25_000;

describe('Bun.serve idleTimeout (VIB-127)', () => {
  it('server/main.ts wires idleTimeout: 0 into Bun.serve', async () => {
    // Brittle-but-cheap source check: any future refactor that drops the
    // knob (or sets a non-zero value lower than a typical Claude turn)
    // tripwires here. Pairs with the live-socket smoke below — together
    // they cover both "the config flag is correct" and "the config flag
    // does what the issue claims" without standing up a full subprocess.
    const main = await Bun.file(
      resolve(import.meta.dir, '../server/main.ts'),
    ).text();
    expect(main).toMatch(/idleTimeout:\s*0\b/);
  });

  it(
    'SSE channel survives >=15s idle (longer than the default 10s)',
    async () => {
      const app = new Hono();
      app.get('/idle-stream', (c) =>
        streamSSE(c, async (stream) => {
          await stream.writeSSE({ event: 'open', data: 'ready' });
          // Idle for >10s — the default Bun.serve idleTimeout. With the
          // pre-VIB-127 default the connection would be severed here.
          await Bun.sleep(IDLE_MS);
          await stream.writeSSE({ event: 'tick', data: 'survived' });
        }),
      );

      const server = Bun.serve({
        port: 0,
        hostname: 'localhost',
        // Mirror server/main.ts — the fix under test.
        idleTimeout: 0,
        fetch: app.fetch,
      });

      try {
        const res = await fetch(
          `http://localhost:${server.port}/idle-stream`,
        );
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const events: string[] = [];

        while (events.length < 2) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            const eventLine = part
              .split('\n')
              .find((l) => l.startsWith('event:'));
            if (eventLine) events.push(eventLine.slice(6).trim());
          }
        }
        try {
          await reader.cancel();
        } catch {
          /* already cancelled */
        }

        expect(events).toEqual(['open', 'tick']);
      } finally {
        await server.stop(true);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
