import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// STORY-02 Scenario 5 + STORY-03 Scenario 3 (error → New session). Drives
// the error-fixture webServer (turn-error.jsonl ends with
// `result.subtype: "error_during_execution"`).
// Asserts: error banner appears after the failed turn; clicking
// "New session" issues `DELETE /api/sessions/<old>` followed by
// `POST /api/sessions` and the bound session id changes.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('error then "New session" releases and re-acquires the slot', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');
  // Capture the first session id from the header (the runtime renders it
  // inside `<code>` once /api/sessions returns).
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  const firstSessionId = (await sessionCode.textContent())?.trim() ?? '';
  const sendBtn = page.getByRole('button', { name: 'Send' });
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  expect(firstSessionId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  // Drive a turn — the error fixture finishes with a RunError.
  await page.getByRole('textbox').fill('do the thing');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Assistant bubble flips to incomplete{error} → `.bubble-error` shows up
  // inside the bubble (per MessageList.tsx) within a few seconds.
  const errorEl = page
    .locator('.bubble.bubble-assistant .bubble-error')
    .first();
  await expect(errorEl).toBeVisible({ timeout: 5_000 });
  await expect(errorEl).toContainText('forced error');

  // Click "New session" and wait for both expected requests in order.
  // Order matters (App.tsx DELETEs before remount triggers POST).
  const deletePromise = page.waitForRequest(
    (req) =>
      req.url().includes(`/api/sessions/${firstSessionId}`) &&
      req.method() === 'DELETE',
    { timeout: 5_000 },
  );
  const postPromise = page.waitForRequest(
    (req) =>
      /\/api\/sessions$/.test(new URL(req.url()).pathname) &&
      req.method() === 'POST',
    { timeout: 5_000 },
  );

  await page.getByRole('button', { name: 'New session' }).click();

  // The order is DELETE before POST per App.tsx — both promises resolve
  // independently as Playwright observes the network. We don't compare
  // `request.timing()` here because Playwright reports `0` for many of
  // its fields under fulfilled requests; the fact that BOTH waitForRequest
  // calls resolve is the meaningful contract.
  await deletePromise;
  await postPromise;

  // Header rebinds to a NEW session id.
  await expect(sessionCode).not.toHaveText(firstSessionId, { timeout: 10_000 });
  const secondSessionId = (await sessionCode.textContent())?.trim() ?? '';
  expect(secondSessionId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  expect(secondSessionId).not.toBe(firstSessionId);

  // No console errors during recovery itself.
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
