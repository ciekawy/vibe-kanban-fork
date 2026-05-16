// VIB-175 — Playwright spec for the scroll-to-bottom affordance.
//
// Verifies:
//   1. Arrow hidden when at bottom.
//   2. Arrow appears when viewport is not at the bottom.
//   3. Clicking arrow scrolls back to bottom and hides it.
//
// Strategy:
// - Run one turn so the viewport has content and autoScroll pins us at bottom.
// - Inject a 1000px spacer div into thread-viewport so scrollHeight grows past
//   clientHeight, then set scrollTop=0 to put us at the top — well past the
//   50px AT_BOTTOM_THRESHOLD. The scroll listener fires → atBottom=false →
//   arrow renders.
// - Click the arrow → smooth-scroll to bottom → atBottom=true → arrow hides.
//
// Injecting a spacer avoids sending enough real fixture turns to overflow the
// viewport (the mock fixture content fits comfortably in 667px). We bypass
// any race with autoScroll by waiting for the turn to fully complete (Stop
// button gone) before manipulating the viewport.

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.use({ viewport: { width: 375, height: 667 } });

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('scroll-to-bottom arrow hidden at bottom, visible when scrolled up, hides after click (VIB-175)', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');

  // Wait for session.
  await expect(page.locator('.shell-session code')).not.toHaveText(
    '(creating…)',
    { timeout: 10_000 },
  );

  const sendBtn = page.getByTestId('composer-send');

  // Send a message and wait for the turn to complete so autoScroll is idle.
  await page.getByTestId('composer-input').fill('turn 1');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();
  // Wait for a real assistant bubble (not the __optimistic__ placeholder).
  await expect(
    page
      .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
      .first(),
  ).toBeVisible({ timeout: 15_000 });
  // Wait until running stops (Stop button gone) — autoScroll now quiescent.
  await expect(page.getByRole('button', { name: 'Stop' })).not.toBeVisible({
    timeout: 15_000,
  });

  const arrow = page.locator('[data-testid="scroll-to-bottom-btn"]');

  // autoScroll pinned us at the bottom after the turn — arrow must be hidden.
  await expect(arrow).not.toBeVisible();

  // Inject a 1000px spacer at the end of the thread-viewport so the
  // scrollable content overflows the (now-properly-constrained) viewport.
  await page.evaluate(() => {
    const vp = document.querySelector<HTMLElement>('.thread-viewport');
    if (!vp) return;
    const spacer = document.createElement('div');
    spacer.id = 'scroll-test-spacer';
    spacer.style.height = '1000px';
    spacer.style.flexShrink = '0';
    vp.appendChild(spacer);
  });

  // ThreadPrimitive.Viewport `autoScroll` re-pins to the bottom whenever
  // scrollHeight changes, so a bare `vp.scrollTop = 0` is reverted immediately.
  // Real mouse-wheel scrolling on the viewport is the "user scrolled away"
  // signal autoScroll respects — it stops pinning and the scroll position
  // sticks.
  const vpBox = await page.locator('.thread-viewport').boundingBox();
  if (!vpBox) throw new Error('.thread-viewport bbox unavailable');
  await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
  await page.mouse.wheel(0, -2000);

  // scroll event fires → setAtBottom(false) → arrow renders.
  await expect(arrow).toBeVisible({ timeout: 3_000 });

  // Click → smooth-scroll to bottom → checkAtBottom() → atBottom=true → hides.
  await arrow.click();
  await expect(arrow).not.toBeVisible({ timeout: 3_000 });

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
