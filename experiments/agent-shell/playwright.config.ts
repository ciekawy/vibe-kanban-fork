import { defineConfig } from '@playwright/test';

// Three webServer modes, mutually exclusive at process level:
//   default (no env)               → :5180/:5181 success-fixture +
//                                     :5280/:5281 error-fixture for the
//                                     mocked offline suite (basic-turn,
//                                     cancel, recovery, cwd-resolution).
//   AGENT_SHELL_E2E_REAL_CLAUDE=1  → :5380/:5381 only, no fixture, real
//                                     `claude` binary. Used by the opt-in
//                                     smoke spec (VIB-112).
//
// We don't try to run all three at once: Playwright spawns every
// webServer entry regardless of which `--project` filter the run uses,
// so combining real + mocked would needlessly start a real-CLI-capable
// backend on every CI run. Splitting via env keeps the default offline
// path deterministic and the smoke path opt-in.

// Defaults are 5180/5181 (success), 5280/5281 (error), 5380/5381 (real).
// `AGENT_SHELL_E2E_PORT_OFFSET` shifts every port by the same value so a
// second worktree on the same host (a routine setup in this fork's
// agent-orchestrator workflow — multiple Coder/Vibe Kanban worktrees can
// run dev servers concurrently) can run e2e without colliding on the
// fixed defaults. Example: `AGENT_SHELL_E2E_PORT_OFFSET=500` → 5680/5681,
// 5780/5781, 5880/5881.
const PORT_OFFSET = Number.parseInt(
  process.env.AGENT_SHELL_E2E_PORT_OFFSET ?? '0',
  10,
);
const SUCCESS_FRONTEND_PORT = 5180 + PORT_OFFSET;
const SUCCESS_BACKEND_PORT = 5181 + PORT_OFFSET;
const ERROR_FRONTEND_PORT = 5280 + PORT_OFFSET;
const ERROR_BACKEND_PORT = 5281 + PORT_OFFSET;
const REAL_FRONTEND_PORT = 5380 + PORT_OFFSET;
const REAL_BACKEND_PORT = 5381 + PORT_OFFSET;

// VIB-120: mock-fixture webServers ALWAYS spawn fresh — never reuse an
// existing server, even outside CI. Reuse was unsafe because a stale
// `bun run dev` started without `AGENT_SHELL_MOCK_FIXTURE` would silently
// pass Playwright's URL probe; mock-mode tests would then run against a
// real-Claude-capable backend and either hang or fail with confusing
// selector misses. Playwright's `webServer` env only applies to a server
// that *Playwright* spawns, not to one it inherits — so the safest fix
// is to never inherit. The real-Claude smoke server can still reuse
// (env-stable, expensive cold-start). See VIB-125 for the parallel
// port-hijack DX docs.
const reuseRealServer = !process.env.CI;

const RUN_REAL = !!process.env.AGENT_SHELL_E2E_REAL_CLAUDE;

const successServer = {
  command: 'bun run dev',
  url: `http://localhost:${SUCCESS_FRONTEND_PORT}`,
  reuseExistingServer: false,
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
};

const errorServer = {
  command: 'bun run dev',
  url: `http://localhost:${ERROR_FRONTEND_PORT}`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    AGENT_SHELL_FRONTEND_PORT: String(ERROR_FRONTEND_PORT),
    AGENT_SHELL_BACKEND_PORT: String(ERROR_BACKEND_PORT),
    AGENT_SHELL_MOCK_FIXTURE: 'test/fixtures/turn-error.jsonl',
    // VIB-124: pace the error fixture so the activity-indicator-error
    // spec has a real visible window for `data-visible="true"` before
    // the result-line emits the error. 200ms × 7 lines ≈ 1.4s — well
    // under the 5s recovery.spec.ts budget so the existing test is
    // unaffected.
    AGENT_SHELL_MOCK_DELAY_MS: '200',
    VITE_AGENT_SHELL_CWD: '/tmp',
  },
};

// VIB-112: real-Claude smoke. No `AGENT_SHELL_MOCK_FIXTURE` so the spawn
// falls through to `spawnRealClaude`. `VITE_AGENT_SHELL_CWD` defaults to
// `/tmp` so the page mounts a session immediately and Send is enabled
// (URL-query `?cwd=` would also work but is not exercised here). Reuse
// is allowed (outside CI) — the env shape is stable and a real-Claude
// dev server is expensive to bring up, so reusing a hot one is a real
// DX win without the mock-fixture footgun above.
const realServer = {
  command: 'bun run dev',
  url: `http://localhost:${REAL_FRONTEND_PORT}`,
  reuseExistingServer: reuseRealServer,
  timeout: 60_000,
  env: {
    AGENT_SHELL_FRONTEND_PORT: String(REAL_FRONTEND_PORT),
    AGENT_SHELL_BACKEND_PORT: String(REAL_BACKEND_PORT),
    VITE_AGENT_SHELL_CWD: '/tmp',
    // Operators can override CLAUDE_BIN / CLAUDE_MODEL via the calling
    // environment; we don't pin a model here so the user's installed
    // CLI default applies.
  },
};

export default defineConfig({
  testDir: './test/e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  // Always emit the HTML report alongside the list reporter — the smoke
  // spec attaches the session JSONL to the report via testInfo.attach,
  // so the report is the canonical reviewable artifact. `open: 'never'`
  // keeps `bun run test:e2e` non-interactive on dev machines.
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],

  webServer: RUN_REAL ? [realServer] : [successServer, errorServer],

  projects: RUN_REAL
    ? [
        {
          name: 'mock-real',
          testMatch: /real-claude-smoke\.spec\.ts/,
          use: {
            baseURL: `http://localhost:${REAL_FRONTEND_PORT}`,
            browserName: 'chromium',
            // Trace ON (not retain-on-failure) so a green run is also
            // scrubbable post-hoc — the smoke is a verification artifact,
            // not a CI gate.
            trace: 'on',
          },
        },
      ]
    : [
        {
          name: 'mock-success',
          testMatch:
            /(basic-turn|cancel|cwd-resolution|activity-indicator|session-restore|mobile-responsive)\.spec\.ts/,
          use: {
            baseURL: `http://localhost:${SUCCESS_FRONTEND_PORT}`,
            browserName: 'chromium',
            trace: 'retain-on-failure',
          },
        },
        // (Both mocked projects use `trace: retain-on-failure` so any
        // future failure ships a trace.zip under
        // `test-results/<test>/trace.zip` for post-mortem replay via
        // `playwright show-trace`.)
        {
          name: 'mock-error',
          testMatch: /(recovery|activity-indicator-error)\.spec\.ts/,
          use: {
            baseURL: `http://localhost:${ERROR_FRONTEND_PORT}`,
            browserName: 'chromium',
            trace: 'retain-on-failure',
          },
        },
      ],
});
