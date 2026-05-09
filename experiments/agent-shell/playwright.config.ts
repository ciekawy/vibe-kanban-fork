import { defineConfig } from '@playwright/test';

// Two webServers run in parallel on disjoint port pairs:
//   :5180/:5181 → success fixture (basic-turn + cancel specs).
//                 50ms per-line pacing so cancel has a real mid-stream window.
//   :5280/:5281 → error fixture (recovery spec). Default (0ms) pacing so the
//                 error result lands fast and the recovery flow can move on.
// Each project pins to its server via baseURL so tests can `goto('/')`.

const SUCCESS_FRONTEND_PORT = 5180;
const SUCCESS_BACKEND_PORT = 5181;
const ERROR_FRONTEND_PORT = 5280;
const ERROR_BACKEND_PORT = 5281;

const reuseExistingServer = !process.env.CI;

export default defineConfig({
  testDir: './test/e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? 'list' : 'list',

  webServer: [
    {
      command: 'bun run dev',
      url: `http://localhost:${SUCCESS_FRONTEND_PORT}`,
      reuseExistingServer,
      timeout: 60_000,
      env: {
        AGENT_SHELL_FRONTEND_PORT: String(SUCCESS_FRONTEND_PORT),
        AGENT_SHELL_BACKEND_PORT: String(SUCCESS_BACKEND_PORT),
        AGENT_SHELL_MOCK_FIXTURE: 'test/fixtures/turn-with-tool.jsonl',
        // 200ms × 17 fixture lines ≈ 3.4s run — under the 5s basic-turn
        // budget and gives the cancel test ~3s of real mid-stream window
        // (the first AG-UI assistant event lands ~600ms in once the
        // emitter reaches the thinking content_block_start, so 200ms+
        // pacing reliably puts cancel mid-stream rather than mid-init).
        AGENT_SHELL_MOCK_DELAY_MS: '200',
        VITE_AGENT_SHELL_CWD: '/tmp',
      },
    },
    {
      command: 'bun run dev',
      url: `http://localhost:${ERROR_FRONTEND_PORT}`,
      reuseExistingServer,
      timeout: 60_000,
      env: {
        AGENT_SHELL_FRONTEND_PORT: String(ERROR_FRONTEND_PORT),
        AGENT_SHELL_BACKEND_PORT: String(ERROR_BACKEND_PORT),
        AGENT_SHELL_MOCK_FIXTURE: 'test/fixtures/turn-error.jsonl',
        VITE_AGENT_SHELL_CWD: '/tmp',
      },
    },
  ],

  projects: [
    {
      name: 'mock-success',
      testMatch: /(basic-turn|cancel|cwd-resolution)\.spec\.ts/,
      use: {
        baseURL: `http://localhost:${SUCCESS_FRONTEND_PORT}`,
        browserName: 'chromium',
        trace: 'retain-on-failure',
      },
    },
    // (Both projects use `trace: retain-on-failure` so any future failure
    // ships a trace.zip under `test-results/<test>/trace.zip` for
    // post-mortem replay via `playwright show-trace`.)
    {
      name: 'mock-error',
      testMatch: /recovery\.spec\.ts/,
      use: {
        baseURL: `http://localhost:${ERROR_FRONTEND_PORT}`,
        browserName: 'chromium',
        trace: 'retain-on-failure',
      },
    },
  ],
});
