// VIB-161 — Settings panel e2e coverage. Validates:
//   1. Header gear opens the panel; Esc dismisses it (Radix default).
//   2. The placeholder density toggle round-trips through localStorage —
//      change in panel → reload → re-open panel → value preserved.
//   3. Mobile viewport (375×667) shows the same panel without forcing
//      horizontal page scroll (the issue's mobile-sheet AC).
//
// Why this spec exists separately from `rename-dialog.spec.ts`: that
// suite covers a session-bound PATCH flow; this one covers the new
// generic settings surface with no backend side-effects (`localStorage`
// only). Keeping them split makes a future regression bisect cheaper.

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('settings-panel: open via gear, close via Esc', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');
  // Reset persisted state so this test is hermetic against other runs
  // on the same dev server (the success fixture's `.sessions` dir
  // survives across worktrees but localStorage is per-browser-context;
  // Playwright contexts are fresh so the reset is belt-and-braces).
  await page.evaluate(() =>
    window.localStorage.removeItem('agent-shell.settings.v1'),
  );

  const trigger = page.getByTestId('settings-trigger');
  await expect(trigger).toBeVisible();
  await trigger.click();

  const panel = page.getByTestId('settings-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('settings-panel-overlay')).toBeVisible();

  // Esc closes (Radix Dialog default behaviour — proves the focus trap +
  // dismissal wiring is intact without us re-implementing it).
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  expect(consoleErrors).toEqual([]);
});

test('settings-panel: density toggle persists across reload', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() =>
    window.localStorage.removeItem('agent-shell.settings.v1'),
  );

  // Open panel, switch to compact.
  await page.getByTestId('settings-trigger').click();
  const select = page.getByTestId('settings-field-chat-density');
  await expect(select).toHaveValue('normal');
  await select.selectOption('compact');
  await expect(select).toHaveValue('compact');

  // Verify the write landed in localStorage immediately (no useEffect
  // round-trip — the hook writes through synchronously inside set()).
  const stored = await page.evaluate(() =>
    window.localStorage.getItem('agent-shell.settings.v1'),
  );
  expect(stored).not.toBeNull();
  expect(JSON.parse(stored!)).toEqual({ chatDensity: 'compact' });

  // Reload — the lazy initialiser must re-read the persisted value.
  await page.reload();
  await page.getByTestId('settings-trigger').click();
  await expect(page.getByTestId('settings-field-chat-density')).toHaveValue(
    'compact',
  );
});

test('settings-panel: opens on mobile (375×667) without horizontal scroll', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/');
  await page.evaluate(() =>
    window.localStorage.removeItem('agent-shell.settings.v1'),
  );

  await page.getByTestId('settings-trigger').click();
  await expect(page.getByTestId('settings-panel')).toBeVisible();

  // The page itself must not scroll horizontally — the canonical
  // viewport-fit assertion shared with mobile-responsive.spec.ts.
  const overflowPx = await page.evaluate(() => {
    const el = document.documentElement;
    return el.scrollWidth - el.clientWidth;
  });
  expect(
    overflowPx,
    `mobile settings-panel: page scrollWidth exceeds clientWidth by ${overflowPx}px`,
  ).toBeLessThanOrEqual(1);
});
