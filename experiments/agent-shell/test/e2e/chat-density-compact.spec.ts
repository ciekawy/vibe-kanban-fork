// VIB-162 — Compact chat density e2e coverage. Validates:
//   1. Default mount is `normal` — no `data-density` attribute, chat
//      text renders at the `--chat-text-size` default (~15.2px).
//   2. Switching to compact via SettingsPanel flips
//      `<body data-density="compact">` and shrinks chat text by ~15%
//      to ~12.96px (0.81rem at 16px root).
//   3. The shrink also lands on the running assistant bubble — drives a
//      basic turn against the success fixture so a `.bubble-assistant
//      .bubble-body` exists, then asserts its font-size.
//   4. At 375×667 mobile, compact mode still fits without horizontal
//      page overflow (parity with the VIB-121 viewport-fit floor).
//
// CSS-token-driven sizes: at 16px root, default text token 0.95rem =
// 15.2px and compact text token 0.81rem = 12.96px. We assert against
// the px values Playwright reports from getComputedStyle since
// `toHaveCSS` resolves rem to px.

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

const SETTINGS_KEY = 'agent-shell.settings.v1';

const NORMAL_PX = 15.2; // 0.95rem × 16px
const COMPACT_PX = 12.96; // 0.81rem × 16px

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('chat-density: default mount is normal mode', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');
  await page.evaluate((key) => window.localStorage.removeItem(key), SETTINGS_KEY);
  await page.reload();

  // App's useEffect mirrors chatDensity into `<body data-density="...">`.
  // Normal mode → attribute is `"normal"` (the hook always writes;
  // absence would also be fine, but we standardise on always-writing).
  await expect(page.locator('body')).toHaveAttribute('data-density', 'normal');

  // Composer is always present pre-turn; assert its font-size resolves
  // to the normal token (~15.2px).
  const composer = page.locator('.composer-input');
  await expect(composer).toBeVisible();
  await expect(composer).toHaveCSS('font-size', `${NORMAL_PX}px`);

  expect(consoleErrors).toEqual([]);
});

test('chat-density: compact mode shrinks chat text by ~15%', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');
  await page.evaluate((key) => window.localStorage.removeItem(key), SETTINGS_KEY);

  // Open settings, switch to compact.
  await page.getByTestId('settings-trigger').click();
  const select = page.getByTestId('settings-field-chat-density');
  await select.selectOption('compact');
  // Close the panel so it doesn't shadow the shell while we assert on
  // composer/bubble.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-panel')).toBeHidden();

  // `<body data-density="compact">` should be set by App's useEffect.
  await expect(page.locator('body')).toHaveAttribute('data-density', 'compact');

  // Composer text shrinks.
  const composer = page.locator('.composer-input');
  await expect(composer).toHaveCSS('font-size', `${COMPACT_PX}px`);

  // Drive a basic turn so an assistant bubble exists, then assert it
  // also follows the compact token. Reuses the success fixture's
  // turn-with-tool.jsonl pacing.
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  const sendBtn = page.getByRole('button', { name: 'Send' });
  await composer.fill('list files in /tmp');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  const assistantBody = page
    .locator(
      '.bubble.bubble-assistant:not([data-message-id^="__optimistic"]) .bubble-body',
    )
    .first();
  await expect(assistantBody).toBeVisible({ timeout: 5_000 });
  await expect(assistantBody).toHaveCSS('font-size', `${COMPACT_PX}px`);

  expect(consoleErrors).toEqual([]);
});

test('chat-density: compact mode persists across reload', async ({ page }) => {
  await page.goto('/');
  await page.evaluate((key) => window.localStorage.removeItem(key), SETTINGS_KEY);

  // Set compact via the panel.
  await page.getByTestId('settings-trigger').click();
  await page
    .getByTestId('settings-field-chat-density')
    .selectOption('compact');
  await page.keyboard.press('Escape');

  await page.reload();

  // After reload the lazy initialiser in `useSettings` re-reads the
  // persisted value, App's useEffect re-applies the attribute, and the
  // compact CSS tokens flip on the same mount. No interaction required.
  await expect(page.locator('body')).toHaveAttribute('data-density', 'compact');
  await expect(page.locator('.composer-input')).toHaveCSS(
    'font-size',
    `${COMPACT_PX}px`,
  );
});

test('chat-density: compact at 375×667 — no horizontal overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/');
  await page.evaluate(
    (key) =>
      window.localStorage.setItem(
        key,
        JSON.stringify({ chatDensity: 'compact' }),
      ),
    SETTINGS_KEY,
  );
  await page.reload();

  await expect(page.locator('body')).toHaveAttribute('data-density', 'compact');

  // Same viewport-fit assertion shared with mobile-responsive.spec.ts.
  // A density-driven width regression would surface here (e.g. a button
  // padding rule that overshot the available row width).
  const overflowPx = await page.evaluate(() => {
    const el = document.documentElement;
    return el.scrollWidth - el.clientWidth;
  });
  expect(
    overflowPx,
    `compact @ 375px: page scrollWidth exceeds clientWidth by ${overflowPx}px`,
  ).toBeLessThanOrEqual(1);
});
