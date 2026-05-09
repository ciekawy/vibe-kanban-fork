import { Hono } from 'hono';
import { env } from './env.ts';

const app = new Hono();

app.get('/api/health', (c) =>
  c.json({ ok: true, version: env.version }),
);

const server = Bun.serve({
  port: env.backendPort,
  fetch: app.fetch,
});

console.log(
  `[agent-shell] backend listening on http://localhost:${server.port}`,
);
