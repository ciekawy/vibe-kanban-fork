import { env } from './env.ts';
import { buildRoutes } from './routes.ts';
import { startIdleSweep } from './sessions.ts';

const app = buildRoutes();
startIdleSweep();

const server = Bun.serve({
  port: env.backendPort,
  hostname: env.host,
  // VIB-127: Bun.serve's default `idleTimeout` is 10s and applies while a
  // response is streaming. Real Opus 4.x turns frequently spend >10s
  // between AG-UI events (long thinking blocks, tool round-trips), and the
  // SSE heartbeat (`HEARTBEAT_MS = 15s`) is itself longer than the default
  // — so the wire was severed before the first heartbeat could rescue it.
  // `0` disables the timeout entirely; per Bun docs this is the documented
  // knob for long-lived SSE streams. The PoC is a single-user local server,
  // so the trade-off (idle keep-alive sockets aren't auto-reaped) is fine.
  // Bun's max for non-zero values is 255s, which would also work; we pick
  // 0 to remove the entire timing class instead of pushing it past one
  // model's worst case.
  idleTimeout: 0,
  fetch: app.fetch,
});

console.log(
  `[agent-shell] backend listening on http://${server.hostname ?? env.host}:${server.port} ` +
    `(session_dir=${env.sessionDir})`,
);
