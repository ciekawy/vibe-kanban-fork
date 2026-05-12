// VIB-149 — Execution status badge e2e coverage.
//
// Asserts the 5-state enum surfaces correctly:
//   - `idle` before any input (the only state reachable without a turn)
//   - `running` while the mock turn is in flight
//   - back to `idle` after the run completes
//
// `queued` and `awaiting-approval` are reserved for v0.2 and can't be
// driven from the current backend; the badge enum is unit-evidenced by
// the source code (every state has its own CSS branch + label) — this
// spec covers the live, reachable states.

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('exec-status-badge: idle → running → idle across a turn', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto('/');

  // Wait for the session to bind (so `idle` is reachable; before bind
  // the runtime is in a transient cwd-resolution state that can
  // briefly flash a different label).
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  const badge = page.getByTestId('exec-status-badge');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute('data-status', 'idle');

  // Drive a turn — badge must flip to `running`.
  await page.getByTestId('composer-input').fill('hello');
  await expect(page.getByTestId('composer-send')).toBeEnabled({
    timeout: 5_000,
  });
  await page.getByTestId('composer-send').click();
  await expect(badge).toHaveAttribute('data-status', 'running', {
    timeout: 5_000,
  });

  // Turn settles → back to `idle`.
  await expect(badge).toHaveAttribute('data-status', 'idle', {
    timeout: 10_000,
  });

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
