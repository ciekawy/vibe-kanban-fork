import { env } from './env.ts';
import { buildRoutes } from './routes.ts';
import { startIdleSweep } from './sessions.ts';

const app = buildRoutes();
startIdleSweep();

const server = Bun.serve({
  port: env.backendPort,
  fetch: app.fetch,
});

console.log(
  `[agent-shell] backend listening on http://localhost:${server.port} ` +
    `(session_dir=${env.sessionDir})`,
);
