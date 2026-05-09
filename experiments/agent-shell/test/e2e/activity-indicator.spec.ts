import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// VIB-117 — activity indicator while a turn is in flight.
// Drives the success-fixture webServer (turn-with-tool.jsonl, 200ms paced).
// Asserts:
//   1. Send is enabled before sending.
//   2. Within 200ms of clicking Send, Send becomes disabled (visually
//      muted via `:disabled` styling) and Stop appears alongside it.
//   3. The "Agent is thinking…" indicator is visible at least until the
//      first assistant content lands.
//   4. After the run finishes (RunFinished), Send re-enables, Stop hides,
//      and the thinking indicator hides.
//   5. No console errors throughout.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('activity indicator: Send disables, indicator shows, both reset on RunFinished', async ({
  page,
}) => {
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

  // Pre-send: Send visible+enabled, indicator hidden.
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  await expect(indicator).toHaveAttribute('data-visible', 'false');

  await page.getByRole('textbox').fill('list files in /tmp');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Within ~200ms Send must flip to disabled. assistant-ui's
  // ExternalStoreRuntime mounts the user message synchronously off the
  // append, then the backend's RunStarted lands shortly after — the
  // disabled flip is bounded by SSE round-trip on a paced fixture, so we
  // give a comfortable 1.5s budget that's still well under "noticeable".
  await expect(sendBtn).toBeDisabled({ timeout: 1_500 });

  // Stop is visible alongside Send (parallel renders rather than the
  // older swap pattern).
  const stopBtn = page.getByRole('button', { name: 'Stop' });
  await expect(stopBtn).toBeVisible({ timeout: 2_000 });
  await expect(sendBtn).toBeVisible();
  await expect(sendBtn).toBeDisabled();

  // Thinking indicator is rendered visible. Note: with the 200ms-paced
  // fixture the first assistant `Custom{thinking}` event lands ~600ms in,
  // and our reducer's `appendOrExtendThinkingPart` adds a part — at which
  // point our `assistantHasStartedStreaming` flips true and the indicator
  // hides. So we only check it was visible at least once after dispatch.
  await expect(indicator).toHaveAttribute('data-visible', 'true', {
    timeout: 1_500,
  });

  // Wait for the real assistant bubble to finish streaming (the basic-turn
  // fixture completes within ~3.4s).
  const assistantBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(assistantBubble).toBeVisible({ timeout: 5_000 });

  // After RunFinished: Stop hidden, indicator hidden, and Send re-enables
  // once we re-fill the textarea (the composer clears it on send, so the
  // empty-text path otherwise keeps Send disabled for the right reason).
  await expect(stopBtn).toBeHidden({ timeout: 5_000 });
  await expect(indicator).toHaveAttribute('data-visible', 'false', {
    timeout: 5_000,
  });
  // aria-busy must clear too — the spinner is gone, the title rotates to
  // the empty-text hint, and the button is no longer running.
  await expect(sendBtn).not.toHaveAttribute('aria-busy', 'true');
  await page.getByRole('textbox').fill('follow-up');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
