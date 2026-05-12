// VIB-149 — Thread rename dialog e2e coverage.
//
// Flow:
//   1. Open the session picker (header toggle).
//   2. Click the row's rename pencil → dialog opens with the cwd
//      pre-filled as the suggested name.
//   3. Type a new name, click Save → PATCH /api/sessions/:id fires,
//      dialog closes, the row's primary label updates to the new name.
//
// Negative path:
//   - Empty name → Submit disabled.
//   - Cancel button → dialog closes without mutating the row.

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('rename-dialog: open, save, picker reflects new name', async ({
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
  const currentSessionId = (await sessionCode.textContent())?.trim();
  expect(currentSessionId, 'current session id must be readable').toBeTruthy();

  // Open session picker.
  await page.getByTestId('session-picker-toggle').click();
  await expect(page.getByTestId('session-picker-panel')).toBeVisible();

  // Target the CURRENT session's row (scoped by data-session-id) so the
  // test is robust against accumulated JSONL files left over from prior
  // test-runs on this dev server — `data-current="true"` is also a
  // signal but multiple worktrees sharing a sessionDir don't share
  // process state, so the id selector is the safest scope.
  const currentRow = page.locator(
    `[data-testid="session-picker-item"][data-session-id="${currentSessionId}"]`,
  );
  await expect(currentRow).toBeVisible({ timeout: 5_000 });
  const renameBtn = currentRow.getByTestId('session-picker-item-rename');
  await expect(renameBtn).toBeVisible();
  await renameBtn.click();

  // Dialog mounts.
  const dialog = page.getByTestId('rename-dialog');
  await expect(dialog).toBeVisible();

  // Pre-fill is the cwd (suggested).
  const input = page.getByTestId('rename-dialog-input');
  await expect(input).toBeFocused();
  // Clear the suggested value and type a fresh name.
  await input.fill('');
  await expect(page.getByTestId('rename-dialog-submit')).toBeDisabled();
  await input.fill('my-test-thread');

  // Save → dialog closes.
  const submit = page.getByTestId('rename-dialog-submit');
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(dialog).toHaveCount(0, { timeout: 5_000 });

  // The picker row now shows the new name as the primary label.
  await expect(
    currentRow.getByTestId('session-picker-item-name'),
  ).toContainText('my-test-thread');

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('rename-dialog: cancel keeps the current-row unchanged', async ({
  page,
}) => {
  await page.goto('/');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  const currentSessionId = (await sessionCode.textContent())?.trim();
  expect(currentSessionId).toBeTruthy();

  await page.getByTestId('session-picker-toggle').click();
  const currentRow = page.locator(
    `[data-testid="session-picker-item"][data-session-id="${currentSessionId}"]`,
  );
  await currentRow.getByTestId('session-picker-item-rename').click();

  const dialog = page.getByTestId('rename-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('rename-dialog-cancel').click();
  await expect(dialog).toHaveCount(0);
  // The CURRENT row must remain in cwd-primary mode (no name pill).
  await expect(
    currentRow.getByTestId('session-picker-item-name'),
  ).toHaveCount(0);
});
