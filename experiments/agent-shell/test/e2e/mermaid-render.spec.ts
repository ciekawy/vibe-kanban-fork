// VIB-149 — Mermaid renderer e2e coverage.
//
// Runs against the mock-mermaid fixture (`turn-with-mermaid.jsonl`)
// whose assistant text contains a ```mermaid graph TD …``` fence.
// Asserts:
//   • A `<div data-testid="mermaid-block">` mounts inside the assistant
//     bubble.
//   • The renderer lands in `data-state="ready"` (i.e. Mermaid loaded
//     successfully + the iframe was injected).
//   • The iframe carries the strictest `sandbox=""` attribute (NO
//     allow-scripts, NO allow-same-origin, NO
//     allow-popups-to-escape-sandbox — the last is an A3 anti-pattern).

import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('mermaid-render: fence renders to a sandboxed iframe', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (isExpected409Noise(m)) return;
    // The strict `sandbox=""` correctly blocks any inline scripts Mermaid
    // emits in its SVG (Mermaid's v11 output occasionally embeds
    // <script> blocks regardless of `securityLevel: 'strict'`). The
    // browser logs the block as a console error — that's EVIDENCE the
    // sandbox is doing its job, not a regression. Filter it.
    if (m.text().includes("Blocked script execution in 'about:srcdoc'")) return;
    consoleErrors.push(m.text());
  });

  await page.goto('/');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  // Send a message to drive the fixture turn.
  await page.getByTestId('composer-input').fill('show me a diagram');
  await expect(page.getByTestId('composer-send')).toBeEnabled({
    timeout: 5_000,
  });
  await page.getByTestId('composer-send').click();

  // Wait for the assistant bubble to land.
  const assistantBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(assistantBubble).toBeVisible({ timeout: 5_000 });
  await expect(assistantBubble).toContainText('tiny diagram');

  // Mermaid block lands in `ready` state.
  const block = page.getByTestId('mermaid-block').first();
  await expect(block).toBeVisible({ timeout: 15_000 });
  await expect(block).toHaveAttribute('data-state', 'ready', {
    timeout: 15_000,
  });

  // Iframe is strict-sandboxed. `sandbox` MUST be empty string (no
  // allow-* tokens). A non-empty `sandbox` here would mean a regression
  // toward A3's flagged anti-pattern (`allow-popups-to-escape-sandbox`).
  const iframe = page.getByTestId('mermaid-block-iframe').first();
  await expect(iframe).toHaveAttribute('sandbox', '');

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
