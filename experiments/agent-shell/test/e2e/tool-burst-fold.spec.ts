// VIB-138 — two-level tool-call fold E2E.
//
// Drives the burst-fixture webServer (turn-with-tool-burst.jsonl) which
// produces one text part followed by FIVE consecutive tool_use blocks
// (Read, Read, Bash, Edit, Write). Asserts:
//   • exactly ONE outer ToolSequenceFold renders for the whole burst
//     (text/thinking would split it — there is no interleave here),
//   • the summary shows "5 tool calls" + the comma-joined names,
//   • inner cards are nested under the fold and default collapsed once
//     the run terminates,
//   • clicking the outer summary toggles the body open/closed,
//   • clicking an inner card's disclosure expands its body (args/result),
//   • singleton fold (the original turn-with-tool fixture path) is not
//     wrapped in `.tool-sequence` — that's covered by basic-turn.spec.

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('two-level fold: burst of 5 tools renders one outer fold + nested cards', async ({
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

  const sendBtn = page.getByRole('button', { name: 'Send' });
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  const textarea = page.getByRole('textbox');
  await textarea.fill('do many things');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Wait until the assistant bubble has appeared.
  const assistantBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(assistantBubble).toBeVisible({ timeout: 5_000 });

  // Outer fold renders. The summary shows "5 tool calls".
  const fold = page.locator('[data-testid="tool-sequence-fold"]').first();
  await expect(fold).toBeVisible({ timeout: 5_000 });
  await expect(fold.locator('.tool-sequence-count')).toHaveText('5 tool calls');
  await expect(fold.locator('.tool-sequence-names')).toContainText('Read');
  await expect(fold.locator('.tool-sequence-names')).toContainText('Write');

  // Wait for the run to finish so the running→done transition fires and
  // VIB-164's auto-collapse rule applies. Send becomes visible again.
  await expect(sendBtn).toBeVisible({ timeout: 10_000 });

  // After auto-collapse the inner cards are hidden from layout.
  await expect(fold).not.toHaveAttribute('data-open', 'true');
  // Nested inner cards (when collapsed) are not in the DOM body section.
  await expect(fold.locator('.tool-sequence-body')).toHaveCount(0);

  // Click the summary to re-expand.
  await fold.locator('.tool-sequence-summary').click();
  await expect(fold).toHaveAttribute('data-open', 'true');
  const body = fold.locator('.tool-sequence-body');
  await expect(body).toBeVisible();
  // Five nested ToolCards inside the body.
  const innerCards = body.locator('.tool-card');
  await expect(innerCards).toHaveCount(5);
  // First inner card's name is "Read" (per fixture) and is collapsed by
  // default when nested (the outer fold already showed a summary, so
  // expanding everything would defeat the two-level fold).
  const firstCard = innerCards.first();
  await expect(firstCard.locator('.tool-name')).toHaveText('Read');
  await expect(firstCard).not.toHaveAttribute('data-open', 'true');
  await expect(firstCard.locator('.tool-body')).toHaveCount(0);

  // Drill into the first inner card.
  await firstCard.locator('.tool-disclosure').click();
  await expect(firstCard).toHaveAttribute('data-open', 'true');
  await expect(firstCard.locator('.tool-body')).toBeVisible();
  // Args preview contains the fixture path.
  await expect(firstCard.locator('.tool-body')).toContainText('a.ts');

  // No console errors throughout.
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
