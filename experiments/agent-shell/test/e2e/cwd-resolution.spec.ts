import { expect, test } from '@playwright/test';
import { cleanBackend } from './_helpers';

// VIB-111 coverage. Verifies the `useAgentShellRuntime` cwd resolution
// chain (URL → localStorage → env) actually wires the resolved value into
// the `POST /api/sessions { cwd }` payload — not just that some session
// is created. Each test sets a distinct cwd source (different from the
// webServer's `VITE_AGENT_SHELL_CWD=/tmp`) and asserts that value lands
// on the wire.
//
// Note: we don't drive a turn here. The mock-success webServer's fixture
// ignores the `cwd` value (it replays a JSONL fixture regardless), so any
// existing directory works. We use `/var/tmp` because it exists on every
// POSIX system Playwright runs on.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('?cwd= URL parameter wins over VITE_AGENT_SHELL_CWD', async ({ page }) => {
  // Capture the cwd used by the runtime's session-create POST. The path
  // shape is /api/sessions (no trailing id), method POST.
  let postedCwd: string | undefined;
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path !== '/api/sessions') return;
    try {
      postedCwd = JSON.parse(req.postData() ?? '{}').cwd;
    } catch {
      /* ignore non-JSON probes */
    }
  });

  await page.goto('/?cwd=/var/tmp');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  expect(postedCwd).toBe('/var/tmp');
});

test('localStorage cwd wins over VITE_AGENT_SHELL_CWD', async ({ page }) => {
  // Seed localStorage before any page scripts run so the lazy-init
  // `useState` initializer in `useAgentShellRuntime` reads our value.
  await page.addInitScript(() => {
    window.localStorage.setItem('agent-shell.cwd', '/var/tmp');
  });

  let postedCwd: string | undefined;
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path !== '/api/sessions') return;
    try {
      postedCwd = JSON.parse(req.postData() ?? '{}').cwd;
    } catch {
      /* ignore */
    }
  });

  await page.goto('/');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  expect(postedCwd).toBe('/var/tmp');
});

test('?cwd= URL parameter wins over localStorage', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('agent-shell.cwd', '/var/tmp');
  });

  let postedCwd: string | undefined;
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path !== '/api/sessions') return;
    try {
      postedCwd = JSON.parse(req.postData() ?? '{}').cwd;
    } catch {
      /* ignore */
    }
  });

  // URL says /tmp, localStorage says /var/tmp → URL must win.
  await page.goto('/?cwd=/tmp');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  expect(postedCwd).toBe('/tmp');
});
