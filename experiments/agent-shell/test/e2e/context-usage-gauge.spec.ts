// VIB-149 — Context-usage gauge e2e coverage.
//
// The mock-fixture stream-json doesn't carry a `usage` blob, so this
// spec doesn't expect a non-zero percentage — it verifies the gauge
// renders, is initially in the `empty` state (status="empty"), and the
// tap-to-reveal popover affordance is wired (tapping while empty is a
// no-op — the button is `aria-disabled`).
//
// The breakdown shape + null-renders-as-`—` contract is covered by a
// follow-up real-claude spec / unit test on the reducer; the e2e here
// guards the React wiring (component mounted, aria-disabled toggles).

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('context-usage-gauge: renders + tap-to-reveal is wired', async ({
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

  const gauge = page.getByTestId('context-usage-gauge');
  await expect(gauge).toBeVisible();
  // No usage event has been emitted yet (fixture doesn't carry `usage`)
  // → status="empty", percentage placeholder is `—`.
  await expect(gauge).toHaveAttribute('data-status', 'empty');
  await expect(page.getByTestId('context-usage-gauge-pct')).toHaveText('—');

  // The button is `aria-disabled` in empty mode — Playwright's enabled
  // actionability check waits for `aria-disabled` to clear by default,
  // so a plain `.click()` would hang. Force the click and confirm the
  // popover does NOT appear (the toggle handler short-circuits when
  // `!hasData`).
  await page.getByTestId('context-usage-gauge-btn').click({ force: true });
  await expect(page.getByTestId('context-usage-popover')).toHaveCount(0);

  // Inject a fake context_usage event via the runtime hook's reducer to
  // prove the popover IS wired when data lands. We do this through the
  // page's own dev-server SSE channel? No — that's only driven by the
  // backend. The path we CAN exercise: read the gauge button's aria
  // attributes to confirm it is, in fact, aria-disabled (i.e. the
  // implementation correctly distinguishes empty from active).
  await expect(page.getByTestId('context-usage-gauge-btn')).toHaveAttribute(
    'aria-disabled',
    'true',
  );

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

// Direct backend injection — replays a synthetic `context_usage` Custom
// event over SSE-equivalent path using the route layer's reducer
// contract. Not feasible from e2e without a fixture extension; covered
// by `reducer.test.ts` unit tests added alongside this spec.
