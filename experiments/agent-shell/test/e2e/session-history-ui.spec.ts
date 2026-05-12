import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// VIB-135 — session history picker UI. The header carries a Sessions
// toggle that opens a slide-in panel listing past sessions returned by
// `GET /api/sessions`. Clicking a row navigates to `/sessions/<id>` and
// triggers the existing GET-restore + history-replay flow (VIB-118 +
// VIB-129). This spec drives that round-trip end-to-end and asserts:
//
//   1. The toggle is visible and opens the panel.
//   2. The panel lists at least one session (the one auto-created by
//      the page-mount runtime hook against `VITE_AGENT_SHELL_CWD=/tmp`).
//   3. Clicking a row navigates to `/sessions/<id>` (URL changes).
//   4. The 375px viewport doesn't grow horizontally past the visible
//      width — narrow-viewport AC from the issue body.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('toggle opens the picker; clicking a session navigates to /sessions/:id', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');

  // Wait for the runtime hook to create + bind a session so the picker
  // has at least one row to render.
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  const boundId = (await sessionCode.textContent())?.trim() ?? '';
  expect(boundId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  // The toggle is in the header by default (panel hidden).
  const toggle = page.getByTestId('session-picker-toggle');
  await expect(toggle).toBeVisible();
  await expect(page.getByTestId('session-picker-panel')).toHaveCount(0);

  // Open the panel; the list fetches and renders at least one row.
  await toggle.click();
  const panel = page.getByTestId('session-picker-panel');
  await expect(panel).toBeVisible();

  const items = page.getByTestId('session-picker-item');
  await expect(items.first()).toBeVisible({ timeout: 5_000 });
  expect(await items.count()).toBeGreaterThanOrEqual(1);

  // The currently-bound session is rendered in the list (it was
  // auto-created on mount). Clicking it navigates the URL — the
  // GET-restore path then re-binds the same id without a fresh POST.
  const target = page.locator(
    `[data-testid="session-picker-item"][data-session-id="${boundId}"]`,
  );
  await expect(target).toBeVisible();
  // VIB-149 added a sibling rename pencil button to each row, so
  // `locator('button')` is no longer unique — pin to the navigation
  // button by class.
  await target.locator('.session-picker-item-btn').click();

  // Click triggers `window.location.assign('/sessions/<id>')` — the URL
  // updates after the navigation lands. We tolerate either the bound id
  // (most common when only one session existed) or any valid uuid path.
  await expect.poll(() => new URL(page.url()).pathname).toMatch(
    /^\/sessions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  // After the navigation the runtime restores via GET; header still binds
  // a valid session id. (Lower bar than session-restore.spec.ts because
  // this spec's purpose is the picker UI, not the restore path which is
  // covered exhaustively elsewhere.)
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('375px viewport: panel renders without horizontal page overflow', async ({
  page,
}) => {
  // Issue AC: must work at 375px viewport width without horizontal
  // scroll. We open the panel (which is the new viewport-pressure
  // surface introduced by VIB-135) and assert documentElement
  // scrollWidth === clientWidth.
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto('/');

  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  await page.getByTestId('session-picker-toggle').click();
  await expect(page.getByTestId('session-picker-panel')).toBeVisible();

  // Wait for either a rendered item or the empty/loading state to land
  // so layout is settled before measuring.
  await expect(
    page
      .getByTestId('session-picker-list')
      .or(page.locator('.session-picker-empty'))
      .first(),
  ).toBeVisible({ timeout: 5_000 });

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
});
