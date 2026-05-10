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
  // and the reducer flips `currentRunHasContent` to true on the first
  // assistant content event of the run (VIB-130) — at which point the
  // indicator hides. So we only check it was visible at least once after
  // dispatch.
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

// VIB-124 — locks the indicator's hide-on-cancel branch.
// CODEX residual note from VIB-117 round-1 review: the cancel branch was
// covered by reducer reasoning (`RunFinished{cancelled}` clears `isRunning`
// uniformly), but lacked a dedicated E2E assertion. This test fills the gap.
//
// To prove the cancel path is what hides the indicator (and not the
// post-content path), the test:
//   1. Waits for `indicator[data-visible="true"]` AND `Stop` visible.
//   2. **Pre-content guard**: asserts zero real assistant bubbles exist
//      at click time (the optimistic placeholder is filtered out via the
//      `:not([data-message-id^="__optimistic"])` selector). This rules out
//      the alternate branch where the reducer's `currentRunHasContent`
//      flag (VIB-130) has already flipped and hidden the indicator on
//      content arrival rather than on cancel.
//   3. Clicks Stop.
//   4. Asserts `aria-busy` clears on Send — proves `state.isRunning`
//      actually flipped to false on `RunFinished{cancelled}`. Without
//      this, the post-`data-visible="false"` assertion would pass
//      vacuously if the indicator had hidden for any other reason.
//   5. Asserts indicator hides + Stop hides.
//
// With the 200ms-paced success fixture the first assistant `Custom{thinking}`
// event lands ~600ms after Send, so the pre-content window is comfortably
// wide for normal CI scheduling. On pathologically slow CI the pre-content
// guard would simply fail loudly (indicator visible but assistant bubble
// already exists) rather than passing vacuously.
test('activity indicator: hides on cancel mid-turn', async ({ page }) => {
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
  const realAssistant = page.locator(
    '.bubble.bubble-assistant:not([data-message-id^="__optimistic"])',
  );

  await page.getByRole('textbox').fill('list files in /tmp');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Indicator visible + Send disabled + Stop ready, all while the run is
  // pre-content. The Stop visibility check is given a tight 1s budget so
  // we fail fast rather than drift into the post-content window if the
  // dev server is sluggish.
  const stopBtn = page.getByRole('button', { name: 'Stop' });
  await expect(stopBtn).toBeVisible({ timeout: 1_000 });
  await expect(indicator).toHaveAttribute('data-visible', 'true', {
    timeout: 1_500,
  });
  await expect(sendBtn).toBeDisabled();

  // Pre-content guard — the cancel below MUST hit while no real assistant
  // bubble exists, otherwise the indicator-hide we observe afterwards would
  // be from the content-arrival branch, not the cancel branch (CODEX
  // VIB-124 round-1 finding). The optimistic placeholder is filtered out
  // by `data-message-id^="__optimistic"`, matching existing specs.
  await expect(realAssistant).toHaveCount(0);

  await stopBtn.click();

  // Post-cancel — `aria-busy` clearing proves `state.isRunning` flipped to
  // false on `RunFinished{cancelled}`. Without this assertion, the
  // `data-visible="false"` check below could pass for any reason
  // (including a pre-existing post-content hide); pinning it to the
  // running-state flip is what locks the cancel-path contract.
  await expect(sendBtn).not.toHaveAttribute('aria-busy', 'true', {
    timeout: 5_000,
  });
  await expect(indicator).toHaveAttribute('data-visible', 'false', {
    timeout: 5_000,
  });
  await expect(stopBtn).toBeHidden({ timeout: 5_000 });

  // Send re-enables once we re-fill the textarea (the composer cleared it
  // on send; without fresh text the empty-text branch keeps Send disabled
  // for an unrelated reason).
  await page.getByRole('textbox').fill('follow-up');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

// VIB-130 — locks the regression that hid the indicator on turn 2+.
//
// Pre-fix, `App.tsx` derived indicator visibility by walking
// `state.messages` from the tail and treating any prior assistant
// message with `parts.length > 0` as "content has started." On turn 2's
// `RunStarted`, the previous turn's completed assistant message was
// still the tail (the new user message hadn't dispatched into the
// reducer yet), so the predicate misfired and the indicator was hidden
// during what should have been the visible window of turn 2.
//
// Post-fix, the reducer tracks `currentRunHasContent` per-run (reset to
// `false` on every real `RunStarted`, flipped to `true` on the first
// assistant text/thinking/tool-call delta of the run). The indicator
// visibility predicate is now `isRunning && !currentRunHasContent`,
// which is identity-independent of `state.messages`.
//
// Note on the mock fixture: `turn-with-tool.jsonl` has a hardcoded
// assistant `message.id = "msg_e2e"`. The reducer's idempotent
// TextMessageStart rule means turn 2's replay does NOT create a new
// assistant message — turn 2's deltas append to the existing one. That
// produces an unusual visual UX (one growing assistant bubble across
// two turns) but the indicator behavior is still cleanly testable: the
// flag toggles correctly across the two `RunStarted` events because
// the reducer's flag logic doesn't depend on message identity.
// Multi-turn UX coverage with two distinct assistant bubbles lives in
// `test/e2e/real-claude/multi-turn.spec.ts` (gated behind the real-CLI
// suite).
test('activity indicator: re-arms on every turn (VIB-130 multi-turn regression)', async ({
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
  const stopBtn = page.getByRole('button', { name: 'Stop' });
  const textarea = page.getByRole('textbox');

  // ── Turn 1 ──────────────────────────────────────────────────────────
  await textarea.fill('first turn');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Indicator visible at start of turn 1.
  await expect(indicator).toHaveAttribute('data-visible', 'true', {
    timeout: 1_500,
  });

  // Wait for turn 1 to complete: indicator hides + Stop hides + aria-busy
  // clears. Don't pin to a specific assistant-bubble selector here —
  // turn 2 will replay against the same fixture and produce
  // appended-content rather than a fresh bubble.
  await expect(indicator).toHaveAttribute('data-visible', 'false', {
    timeout: 10_000,
  });
  await expect(stopBtn).toBeHidden({ timeout: 5_000 });
  await expect(sendBtn).not.toHaveAttribute('aria-busy', 'true');

  // ── Turn 2 — the regression case ─────────────────────────────────────
  // Re-fill the textarea (the composer clears it on send; otherwise the
  // empty-text branch would keep Send disabled — see CLAUDE.md "Send
  // button has multiple disable causes").
  await textarea.fill('second turn');
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Pre-fix this assertion failed: the indicator was suppressed because
  // the predicate read the tail of `state.messages` and saw turn 1's
  // assistant message with content. Post-fix the reducer's
  // `currentRunHasContent` flag has been reset to `false` by turn 2's
  // `RunStarted`, so the indicator re-arms.
  await expect(indicator).toHaveAttribute('data-visible', 'true', {
    timeout: 1_500,
  });
  await expect(sendBtn).toBeDisabled();
  await expect(stopBtn).toBeVisible({ timeout: 1_000 });

  // Indicator hides on the first content delta of turn 2 (same as turn
  // 1). Then the run terminates and Stop hides.
  await expect(indicator).toHaveAttribute('data-visible', 'false', {
    timeout: 10_000,
  });
  await expect(stopBtn).toBeHidden({ timeout: 10_000 });

  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
