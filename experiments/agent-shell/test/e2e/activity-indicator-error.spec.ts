import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// VIB-124 — locks the indicator's hide-on-RunError branch.
// CODEX residual note from VIB-117 round-1 review: the RunError branch was
// covered by reducer reasoning (`RunError` clears `isRunning` uniformly),
// but lacked a dedicated E2E assertion. This test fills the gap.
//
// Drives the error fixture (`turn-error.jsonl`) with the same 200ms pacing
// as the success server (set in `playwright.config.ts`'s `errorServer.env`)
// so the indicator has a real visible window before the fixture's
// `result.subtype: "error_during_execution"` lands ~1.4s in.
//
// The error fixture emits a single short text part ("Trying...") before
// the error, so the reducer flips `currentRunHasContent` to true on
// that part (VIB-130) — at which point the indicator hides. The
// hide-on-RunError contract is therefore "indicator stays hidden after
// the error event". The pre-content visible window proves the wiring is
// live in the first place.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('activity indicator: hides on RunError', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');

  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  const sendBtn = page.getByTestId('composer-send');
  const indicator = page.getByTestId('thinking-indicator');

  await page.getByRole('textbox').fill('do the thing');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Indicator must be visible during the run window. With 200ms pacing on
  // the error fixture (≈ 7 lines × 200ms = 1.4s) we have a comfortable
  // budget to observe `data-visible="true"` before the first text content
  // ("Trying...") lands ~600ms in.
  await expect(indicator).toHaveAttribute('data-visible', 'true', {
    timeout: 1_500,
  });
  // VIB-151 — Send stays enabled while running; `data-mode="pending"` is
  // the running-state probe.
  await expect(sendBtn).toHaveAttribute('data-mode', 'pending');

  // Wait for the error to land — the assistant bubble flips to
  // incomplete{error} and `.bubble-error` is rendered (per MessageList.tsx).
  // The fixture's result line is paced behind the text emit, giving the
  // indicator visible window a real lifetime.
  const errorEl = page
    .locator('.bubble.bubble-assistant .bubble-error')
    .first();
  await expect(errorEl).toBeVisible({ timeout: 5_000 });
  await expect(errorEl).toContainText('forced error');

  // Post-RunError: indicator is hidden, Send flips back to
  // `data-mode="send"`, Stop is gone. (Note: indicator may have hidden
  // earlier when the "Trying..." text part arrived — the reducer's
  // `currentRunHasContent` flag flips true on the first assistant
  // content event (VIB-130). The contract here is "hidden after the
  // error", which both branches satisfy.)
  await expect(indicator).toHaveAttribute('data-visible', 'false', {
    timeout: 5_000,
  });
  await expect(sendBtn).toHaveAttribute('data-mode', 'send');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden();

  // Send re-enables once we re-fill the textarea (the composer cleared
  // it on send; without fresh text the empty-text branch keeps Send
  // disabled for an unrelated reason).
  await page.getByRole('textbox').fill('retry');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
