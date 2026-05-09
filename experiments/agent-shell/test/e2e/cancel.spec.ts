import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// STORY-02 Scenario 4 (cancel mid-turn). Drives the same paced (50ms)
// webServer as basic-turn so Stop has a real mid-stream window.
// Asserts: clicking Stop within ~500ms of the first delta marks the
// assistant message as `incomplete{cancelled}` and Stop becomes Send.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('cancel mid-turn produces (cancelled) annotation', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  const sendBtn = page.getByRole('button', { name: 'Send' });
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  await page.getByRole('textbox').fill('list files in /tmp');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Stop button visible (run is in flight). With 200ms pacing the run
  // lasts ~3.4s — comfortably beyond the click.
  const stopBtn = page.getByRole('button', { name: 'Stop' });
  await expect(stopBtn).toBeVisible({ timeout: 2_000 });

  // Wait for the *real* assistant bubble (NOT assistant-ui's empty
  // `__optimistic__` placeholder, which it auto-inserts whenever
  // isRunning && lastMsg.role !== 'assistant'). Cancelling against the
  // optimistic placeholder leaves the reducer with no running assistant
  // message to flip — `setLastRunningAssistantStatus` is a no-op and the
  // (cancelled) annotation never renders. Waiting for `.thinking` (the
  // first content part the fixture emits) guarantees a real assistant
  // message exists in our reducer state.
  const realAssistant = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(realAssistant).toBeVisible({ timeout: 5_000 });
  await expect(realAssistant.locator('.thinking')).toBeVisible({
    timeout: 5_000,
  });

  // Click Stop while the run is still mid-stream.
  await stopBtn.click();

  // Stop becomes Send shortly after.
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  await expect(stopBtn).toBeHidden();

  await expect(realAssistant.locator('.bubble-meta')).toContainText(
    '(cancelled)',
    { timeout: 5_000 },
  );

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
