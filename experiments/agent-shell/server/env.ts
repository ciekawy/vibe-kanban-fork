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
  get version(): string {
    return pkg.version as string;
  },
};
