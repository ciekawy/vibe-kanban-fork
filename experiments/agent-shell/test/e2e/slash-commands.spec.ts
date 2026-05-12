// VIB-149 — Slash-command popover e2e coverage.
//
// Verifies the `unstable_useSlashCommandAdapter` trigger fires on `/`
// at the start of the composer, the popover renders our 2 v0.1 commands
// (`/clear`, `/dump`), and the items are visible. The popover MUST NOT
// open while the input is empty — assistant-ui only activates the
// trigger when the `/` is actually typed into the composer.

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('slash-commands: popover opens on / and lists /clear + /dump', async ({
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

  const input = page.getByTestId('composer-input');
  await input.click();
  // No popover yet — empty input does not activate the trigger. The
  // `slash-popover` testid only lands on the popover container (which
  // only renders when `open=true`); children render unconditionally
  // (per assistant-ui's `TriggerPopover` source), so we anchor the
  // closed-state assertion to the popover container itself.
  await expect(page.getByTestId('slash-popover')).toHaveCount(0);

  // Type `/` — the trigger char activates the popover.
  await input.press('/');

  // Popover container mounts.
  await expect(page.getByTestId('slash-popover')).toBeVisible({
    timeout: 3_000,
  });
  // Both v0.1 commands render with their labels visible.
  const clearItem = page.getByTestId('slash-popover-item-clear');
  const dumpItem = page.getByTestId('slash-popover-item-dump');
  await expect(clearItem).toBeVisible();
  await expect(dumpItem).toBeVisible();
  await expect(clearItem).toContainText('/clear');
  await expect(dumpItem).toContainText('/dump');

  // Backspace removes the trigger char — popover closes (the trigger
  // requires the `/` to be present in text up to cursor; removing it
  // deactivates the popover).
  await input.press('Backspace');
  await expect(page.getByTestId('slash-popover')).toHaveCount(0);

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
