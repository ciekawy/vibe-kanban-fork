import { resolve } from 'node:path';
import pkg from '../package.json' with { type: 'json' };

const repoRoot = resolve(import.meta.dir, '..');

// Lazy-read process.env on each access so tests can override values via
// `beforeEach` after the module has been imported.
export const env = {
  get backendPort(): number {
    return Number(process.env.AGENT_SHELL_BACKEND_PORT ?? 5181);
  },
  get frontendPort(): number {
    return Number(process.env.AGENT_SHELL_FRONTEND_PORT ?? 5180);
  },
  get host(): string {
    return process.env.AGENT_SHELL_HOST ?? 'localhost';
  },
  get sessionDir(): string {
    return (
      process.env.AGENT_SHELL_SESSION_DIR ?? resolve(repoRoot, '.sessions')
    );
  },
  get claudeBin(): string {
    return process.env.CLAUDE_BIN ?? 'claude';
  },
  get claudeModel(): string | undefined {
    return process.env.CLAUDE_MODEL;
  },
  get mockFixture(): string | undefined {
    return process.env.AGENT_SHELL_MOCK_FIXTURE;
  },
  // Per-line replay delay for `spawnFromFixture` (T7). Default `0` keeps the
  // fast single-chunk path so existing unit tests stay sub-millisecond; a
  // positive value paces the fixture line-by-line so the cancel-during-run
  // E2E variant has a real mid-stream window to issue `POST /cancel`.
  get mockDelayMs(): number {
    const raw = process.env.AGENT_SHELL_MOCK_DELAY_MS;
    if (raw === undefined || raw === '') return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  },
  get version(): string {
    return pkg.version as string;
  },
};
