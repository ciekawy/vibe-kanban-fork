import { execSync } from 'node:child_process';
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

// Defaults are 5180/5181 (success), 5280/5281 (error), 5380/5381 (real),
// 5480/5481 (mermaid — VIB-149).
// `AGENT_SHELL_E2E_PORT_OFFSET` shifts every port by the same value so a
// second worktree on the same host (a routine setup in this fork's
// agent-orchestrator workflow — multiple Coder/Vibe Kanban worktrees can
// run dev servers concurrently) can run e2e without colliding on the
// fixed defaults. Example: `AGENT_SHELL_E2E_PORT_OFFSET=500` → 5680/5681,
// 5780/5781, 5880/5881, 5980/5981.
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
const MERMAID_FRONTEND_PORT = 5480 + PORT_OFFSET;
const MERMAID_BACKEND_PORT = 5481 + PORT_OFFSET;
// VIB-138 — multi-tool burst fixture for the two-level-fold spec. Same
// mock-fixture machinery, separate ports + fixture file. Booting a
// dedicated server is cheaper than retrofitting an existing one with
// conditional assertions for the burst case.
const BURST_FRONTEND_PORT = 5580 + PORT_OFFSET;
const BURST_BACKEND_PORT = 5581 + PORT_OFFSET;

// VIB-120: mock-fixture webServers ALWAYS spawn fresh — never reuse an
// existing server, even outside CI. Reuse was unsafe because a stale
// `bun run dev` started without `AGENT_SHELL_MOCK_FIXTURE` would silently
// pass Playwright's URL probe; mock-mode tests would then run against a
// real-Claude-capable backend and either hang or fail with confusing
// selector misses. Playwright's `webServer` env only applies to a server
// that *Playwright* spawns, not to one it inherits — so the safest fix
// is to never inherit. See VIB-125 for the parallel port-hijack DX docs.
//
// VIB-133: the `real-claude` project (gated suite + smoke) ALSO never
// reuses. Earlier the smoke alone was allowed to reuse outside CI, on
// the rationale that a real-Claude dev server is expensive to bring up.
// With the gated suite (multi-turn, reload-restore, cancel-mid-turn,
// long-turn) the env-stability cost outweighs the cold-start saving:
// `CLAUDE_EFFORT=high` and the absence of `AGENT_SHELL_MOCK_FIXTURE`
// must be enforced for the route-layer assertions to be meaningful, and
// reuse can't tell apart a server with the right env from one without.
const RUN_REAL = !!process.env.AGENT_SHELL_E2E_REAL_CLAUDE;

// VIB-133 R1 review: when `RUN_REAL=1` is set on a host without a
// `claude` binary, Playwright still boots `realServer` (Bun + Vite cold
// start) before any spec-level `test.skip(!isClaudeOnPath, ...)` runs —
// because webServers spawn at config-evaluation time, not per-test. The
// spec-level skip prevents test bodies from running but not the boot
// cost. Gate the webServer here so a missing CLI also skips the boot.
// Spec-level skips remain (defensive — handles e.g. a CLI that vanishes
// between config eval and test run).
function realClaudeBinaryAvailable(): boolean {
  if (!RUN_REAL) return false;
  const bin = process.env.CLAUDE_BIN ?? 'claude';
  try {
    execSync(`command -v ${bin}`, { stdio: 'ignore', shell: '/bin/sh' });
    return true;
  } catch {
    return false;
  }
}
const REAL_HAS_CLI = realClaudeBinaryAvailable();
if (RUN_REAL && !REAL_HAS_CLI) {
  // Surface the reason the run will be a no-op so it doesn't read as a
  // mysterious "0 tests" CI failure.
  console.warn(
    `[playwright.config] AGENT_SHELL_E2E_REAL_CLAUDE=1 but ` +
      `\`${process.env.CLAUDE_BIN ?? 'claude'}\` not on PATH — ` +
      `webServer will not start; specs will self-skip via test.skip().`,
  );
}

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

// VIB-112 / VIB-133: real-Claude server (smoke + gated suite). No
// `AGENT_SHELL_MOCK_FIXTURE` so the spawn falls through to
// `spawnRealClaude`. `VITE_AGENT_SHELL_CWD` defaults to `/tmp` so the
// page mounts a session immediately and Send is enabled (URL-query
// `?cwd=` would also work but is not exercised here).
//
// `CLAUDE_EFFORT=high` is set so the long-turn spec reliably stays in
// the thinking phase past the historical 10s SSE-idle window (B1
// regression test). It applies to all real-claude specs in this run;
// the smoke spec is non-deterministic in any case and the higher effort
// only adds a few seconds. Operators can override `CLAUDE_BIN`,
// `CLAUDE_MODEL`, or `CLAUDE_EFFORT` from the calling environment.
const realServer = {
  command: 'bun run dev',
  url: `http://localhost:${REAL_FRONTEND_PORT}`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    AGENT_SHELL_FRONTEND_PORT: String(REAL_FRONTEND_PORT),
    AGENT_SHELL_BACKEND_PORT: String(REAL_BACKEND_PORT),
    VITE_AGENT_SHELL_CWD: '/tmp',
    CLAUDE_EFFORT: process.env.CLAUDE_EFFORT ?? 'high',
  },
};

// VIB-149: dedicated webServer for the mermaid e2e spec. Same mock-
// fixture machinery as successServer but the fixture's assistant text
// embeds a ```mermaid graph TD …``` fence so the renderer can be
// exercised against a real React mount. Kept separate from the success
// fixture so the existing specs that assert on "list the files" /
// tool-card content don't have to be rewritten.
const mermaidServer = {
  command: 'bun run dev',
  url: `http://localhost:${MERMAID_FRONTEND_PORT}`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    AGENT_SHELL_FRONTEND_PORT: String(MERMAID_FRONTEND_PORT),
    AGENT_SHELL_BACKEND_PORT: String(MERMAID_BACKEND_PORT),
    AGENT_SHELL_MOCK_FIXTURE: 'test/fixtures/turn-with-mermaid.jsonl',
    AGENT_SHELL_MOCK_DELAY_MS: '50',
    VITE_AGENT_SHELL_CWD: '/tmp',
  },
};

const burstServer = {
  command: 'bun run dev',
  url: `http://localhost:${BURST_FRONTEND_PORT}`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    AGENT_SHELL_FRONTEND_PORT: String(BURST_FRONTEND_PORT),
    AGENT_SHELL_BACKEND_PORT: String(BURST_BACKEND_PORT),
    AGENT_SHELL_MOCK_FIXTURE: 'test/fixtures/turn-with-tool-burst.jsonl',
    AGENT_SHELL_MOCK_DELAY_MS: '50',
    VITE_AGENT_SHELL_CWD: '/tmp',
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

  webServer: RUN_REAL
    ? REAL_HAS_CLI
      ? [realServer]
      : []
    : [successServer, errorServer, mermaidServer, burstServer],

  projects: RUN_REAL
    ? [
        {
          // VIB-133: project covers BOTH the original single-file smoke
          // (`real-claude-smoke.spec.ts`) and the new gated suite under
          // `real-claude/*.spec.ts` (multi-turn, reload-restore,
          // cancel-mid-turn, long-turn). Single project so they share
          // the realServer webServer + trace policy.
          name: 'real-claude',
          testMatch:
            /(real-claude-smoke\.spec\.ts|real-claude\/.*\.spec\.ts)/,
          // 120s per test — real Claude can comfortably take 60s on a
          // single multi-step turn; the long-turn spec sets
          // `test.setTimeout(180_000)` for its own larger budget.
          timeout: 120_000,
          use: {
            baseURL: `http://localhost:${REAL_FRONTEND_PORT}`,
            browserName: 'chromium',
            // Trace ON (not retain-on-failure) so a green run is also
            // scrubbable post-hoc — these tests are verification
            // artifacts, not CI gates.
            trace: 'on',
          },
        },
      ]
    : [
        {
          name: 'mock-success',
          testMatch:
            /(basic-turn|cancel|cwd-resolution|cwd-banner|activity-indicator|session-restore|session-history-restore|session-history-ui|mobile-responsive|mid-turn-pending-deliver|mid-turn-pending-cancel|mid-turn-pending-multiple|exec-status-badge|context-usage-gauge|slash-commands|rename-dialog|settings-panel|chat-density-compact|scroll-to-bottom)\.spec\.ts/,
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
        // VIB-149 — mermaid uses its own fixture (turn-with-mermaid)
        // so the success fixture stays unchanged and existing specs
        // keep their content assertions.
        {
          name: 'mock-mermaid',
          testMatch: /mermaid-render\.spec\.ts/,
          use: {
            baseURL: `http://localhost:${MERMAID_FRONTEND_PORT}`,
            browserName: 'chromium',
            trace: 'retain-on-failure',
          },
        },
        {
          name: 'mock-burst',
          testMatch: /tool-burst-fold\.spec\.ts/,
          use: {
            baseURL: `http://localhost:${BURST_FRONTEND_PORT}`,
            browserName: 'chromium',
            trace: 'retain-on-failure',
          },
        },
      ],
});
