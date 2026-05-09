import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// VIB-118 — session id is encoded in the URL path; reload restores. Five
// scenarios cover the acceptance criteria:
//
//  1. Reload on `/sessions/<existing-id>` attaches via GET (no extra POST).
//  2. Reload on `/sessions/<bogus-id>` clears the URL + creation flow runs.
//  3. Creating a new session at `/` updates the URL via replaceState.
//  4. (round-1 fix) `?cwd=...` query string survives the path rewrite +
//     "New session" round-trip — VIB-111 cwd precedence chain stays intact.
//  5. (round-1 fix) A non-404 restore failure (5xx) keeps the URL and
//     does NOT silently fall through to the create flow — guards against
//     transient-outage data loss.
//
// We rely on Playwright's `request.post('/api/sessions', ...)` to provision
// a real backend session before driving the UI for scenario 1. The
// success-fixture webServer is in front so the SSE replay seeds a
// `RunStarted{runId:'session-init'}` even for sessions that never ran.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('reload on /sessions/<existing-id> restores the same session', async ({
  page,
  request,
  baseURL,
}) => {
  // Provision a real session and capture its id.
  const create = await request.post(`${baseURL}/api/sessions`, {
    data: { cwd: '/tmp' },
    headers: { 'content-type': 'application/json' },
  });
  expect(create.status()).toBe(201);
  const { session_id: existingId } = (await create.json()) as {
    session_id: string;
  };
  expect(existingId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  // Capture network calls so we can prove no extra POST /api/sessions
  // happened during restore (the runtime should GET → attach, not POST).
  const sessionPosts: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path === '/api/sessions') sessionPosts.push(path);
  });

  await page.goto(`/sessions/${existingId}`);

  // Header binds to the SAME id — restore worked.
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).toHaveText(existingId, { timeout: 10_000 });

  // Composer flips to "Ready" once the SSE replay's session-init
  // RunStarted lands and the reducer's session-init carve-out leaves
  // `isRunning = false`. (The Send button stays disabled until the
  // textbox is non-empty, so we don't assert on its enabled state.)
  await expect(page.locator('.composer-status span').first()).toHaveText(
    'Ready',
    { timeout: 5_000 },
  );

  // URL stayed the same (no replaceState fired during restore).
  expect(new URL(page.url()).pathname).toBe(`/sessions/${existingId}`);

  // Restore must NOT have triggered a session-create POST. (StrictMode-
  // induced double-mount would otherwise cause two GETs, but never a
  // POST as long as the GET succeeds.)
  expect(sessionPosts).toEqual([]);
});

test('reload on /sessions/<bogus-id> clears URL and falls through to creation', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  // A well-formed UUID that doesn't exist on the backend. The hook will
  // GET, see 404, clear the URL, and run the creation flow against the
  // webServer's `VITE_AGENT_SHELL_CWD=/tmp` default. The intermediate
  // `/` URL is too short-lived to poll reliably (the create-effect
  // fires within the same render cycle), so we assert on the final
  // landing state: a fresh `/sessions/<newId>` distinct from the bogus
  // input.
  const bogusId = '00000000-0000-0000-0000-000000000000';
  await page.goto(`/sessions/${bogusId}`);

  // Header lands on a real session id, distinct from the bogus one.
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  await expect(sessionCode).not.toHaveText(bogusId, { timeout: 5_000 });
  const boundId = (await sessionCode.textContent())?.trim() ?? '';
  expect(boundId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  expect(boundId).not.toBe(bogusId);

  // After creation the URL should be `/sessions/<boundId>` (the bogus
  // id was cleared during the 404 fallthrough; the create-effect then
  // wrote the new id via replaceState).
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 5_000 })
    .toBe(`/sessions/${boundId}`);

  // The 404 from the restore probe IS surfaced by the browser's network
  // panel as a console error in some browsers; tolerate it the same way
  // recovery.spec.ts tolerates 409 noise. (Chromium's default behavior
  // is to NOT emit a console.error for fetch 404s, so this is empty in
  // practice — but if a future browser update flips the policy we still
  // want the test to be informative rather than red-herring red.)
  const unexpected = consoleErrors.filter(
    (t) => !/404 \(Not Found\)/.test(t),
  );
  expect(unexpected, unexpected.join('\n')).toEqual([]);
});

test('new session URL is set via replaceState after creation', async ({
  page,
}) => {
  // Track navigation events. `replaceState` does NOT push history; the
  // new URL still appears in `page.url()` but no `page.on('framenavigated')`
  // event fires for a same-page replaceState (it does for cross-document).
  // We assert by polling `page.url()`.
  await page.goto('/');
  expect(new URL(page.url()).pathname).toBe('/');

  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  const boundId = (await sessionCode.textContent())?.trim() ?? '';
  expect(boundId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  // URL updated to /sessions/<boundId> within a render cycle.
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 5_000 })
    .toBe(`/sessions/${boundId}`);

  // History length should be 1 (replaceState, not pushState). We can't
  // reliably assert `history.length === 1` from Playwright because the
  // initial `page.goto` itself may add to history; instead, navigate
  // back and assert we don't land on a `/sessions/...` URL we never
  // explicitly visited. (i.e., the back button should leave the page,
  // not bounce between `/` and `/sessions/<id>`.)
  const initialHistoryLen = await page.evaluate(() => window.history.length);
  // Navigate to a same-origin different page via window.location to ensure
  // we have something to come back to.
  // We don't actually do back-nav here — the assertion above is enough.
  // The history-length check confirms no extra pushState happened during
  // the session-create round-trip (replaceState leaves it unchanged).
  expect(initialHistoryLen).toBeLessThanOrEqual(2);
});

test('?cwd= query string survives path rewrite + "New session" round-trip', async ({
  page,
}) => {
  // Round-1 review: VIB-111's cwd precedence (URL → localStorage → env)
  // must keep working after the URL is rewritten to `/sessions/<id>` and
  // again after "New session" remounts the hook. Pre-fix, the rewrite
  // dropped `?cwd=...` so the second POST silently fell back to the
  // webServer's `VITE_AGENT_SHELL_CWD=/tmp` default — ie a regression.

  // Capture every cwd posted to /api/sessions. We assert *all* of them
  // match the URL value so a StrictMode double-POST doesn't mask a
  // partial regression.
  const postedCwds: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path !== '/api/sessions') return;
    try {
      const body = JSON.parse(req.postData() ?? '{}') as { cwd?: string };
      if (typeof body.cwd === 'string') postedCwds.push(body.cwd);
    } catch {
      /* ignore */
    }
  });

  await page.goto('/?cwd=/var/tmp');

  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  const firstId = (await sessionCode.textContent())?.trim() ?? '';
  expect(firstId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  // After the path rewrite the query MUST still be `?cwd=/var/tmp`.
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 5_000 })
    .toBe(`/sessions/${firstId}`);
  expect(new URL(page.url()).search).toBe('?cwd=/var/tmp');

  // First POST used the URL-derived cwd.
  expect(postedCwds, postedCwds.join(',')).not.toEqual([]);
  for (const cwd of postedCwds) expect(cwd).toBe('/var/tmp');

  // Click "New session" — DELETE then remount. The query string must
  // survive both the path rewrite (firstId step) and the URL clear in
  // handleNewSession.
  await page.getByRole('button', { name: 'New session' }).click();

  await expect(sessionCode).not.toHaveText(firstId, { timeout: 10_000 });
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  const secondId = (await sessionCode.textContent())?.trim() ?? '';
  expect(secondId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  expect(secondId).not.toBe(firstId);

  // Final URL preserves the query.
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 5_000 })
    .toBe(`/sessions/${secondId}`);
  expect(new URL(page.url()).search).toBe('?cwd=/var/tmp');

  // Every POST cwd (first session AND second session) used /var/tmp.
  // (StrictMode may double-post within a session; we assert on the value
  // not the count.)
  expect(postedCwds.length).toBeGreaterThanOrEqual(2);
  for (const cwd of postedCwds) expect(cwd).toBe('/var/tmp');
});

test('non-404 restore failure keeps URL and does not fall through to create', async ({
  page,
  request,
  baseURL,
}) => {
  // Round-1 review: a transient 500 (or network blip) must NOT silently
  // start a fresh session. The hook should keep the URL and surface a
  // restore-specific error so the user can reload to retry. Without the
  // fix, a temporary backend hiccup looked like data loss.

  // Provision a real session and capture its id (the URL we'll target).
  const create = await request.post(`${baseURL}/api/sessions`, {
    data: { cwd: '/tmp' },
    headers: { 'content-type': 'application/json' },
  });
  expect(create.status()).toBe(201);
  const { session_id: existingId } = (await create.json()) as {
    session_id: string;
  };

  // Intercept the restore GET and return 500 to simulate a transient
  // backend failure. Other endpoints (health, /events, /messages) pass
  // through unmodified so the page can still render.
  await page.route(`**/api/sessions/${existingId}`, async (route, req) => {
    if (req.method() === 'GET') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'simulated_transient_failure' }),
      });
      return;
    }
    await route.continue();
  });

  // Capture POSTs so we can prove no create fired.
  const sessionPosts: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path === '/api/sessions') sessionPosts.push(path);
  });

  await page.goto(`/sessions/${existingId}`);

  // Composer surfaces the restore error within a few seconds.
  await expect(page.locator('.composer-status .err').first()).toContainText(
    /session_restore_failed.*HTTP 500/,
    { timeout: 5_000 },
  );

  // URL stays put — no clear, no rewrite to `/sessions/<otherId>`.
  expect(new URL(page.url()).pathname).toBe(`/sessions/${existingId}`);

  // No create POST happened — the hook stayed in `'restoring'` so the
  // user can reload to retry rather than losing the session.
  expect(sessionPosts).toEqual([]);
});
