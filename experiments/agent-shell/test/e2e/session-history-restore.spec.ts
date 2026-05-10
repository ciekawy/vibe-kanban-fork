import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// VIB-129 — full history replay on reload. Pre-VIB-129 (VIB-108 floor),
// reloading `/sessions/<id>` only restored the last terminal event so
// the composer flipped out of `running` but the assistant's text was
// gone from the DOM. With full replay, the JSONL's `agui_event` lines
// are streamed onto the new SSE channel before the live tail, so the
// reducer reconstructs the entire conversation.
//
// We drive the success-fixture webServer (`turn-with-tool.jsonl`, 200ms
// pacing → ~3.4s turn). That fixture's assistant message contains the
// phrase "list the files" (per the existing basic-turn.spec.ts). After
// the turn completes, we reload the page and assert:
//
//   1. The assistant bubble re-renders WITH the same text (history
//      replay populated the reducer).
//   2. No POST /api/sessions fired during reload (GET-only restore
//      contract from VIB-118; mirroring VIB-133's reload-restore.spec).
//   3. URL still binds to /sessions/<id> (no clear-and-recreate path).
//   4. Composer flips back to `Ready` (no spurious channel_lost banner).

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test('reload after a completed turn restores the assistant text from history replay', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  // Drive a turn through to completion.
  await page.goto('/');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });
  const sessionId = (await sessionCode.textContent())?.trim() ?? '';
  expect(sessionId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );

  await page.getByRole('textbox').fill('list files in /tmp');
  await page.getByRole('button', { name: 'Send' }).click();

  // Wait for the run to complete (Stop → Send), then capture the
  // assistant text so we can compare it after reload.
  const assistantBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(assistantBubble).toContainText('list the files', {
    timeout: 10_000,
  });
  // Wait for the run to settle so the JSONL has the full agui_event
  // sequence (RunFinished is in the log) before we reload.
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible({
    timeout: 10_000,
  });
  const preReloadText = (await assistantBubble.textContent())?.trim() ?? '';
  expect(preReloadText.length).toBeGreaterThan(0);

  // Network watchers spanning the reload — no POST /api/sessions allowed
  // during restore (GET-only contract). Mirrors the assertion pattern
  // VIB-133 added in `reload-restore.spec.ts`.
  const sessionPostsAfterReload: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path === '/api/sessions') sessionPostsAfterReload.push(path);
  });

  await page.reload();

  // Same session bound — URL preserved + restore probe succeeded.
  await expect(sessionCode).toHaveText(sessionId, { timeout: 10_000 });
  expect(new URL(page.url()).pathname).toBe(`/sessions/${sessionId}`);

  // The assistant bubble re-renders with the same content (the full
  // replay re-fed every TextMessageStart/Content event into the
  // reducer). Pin via :not(__optimistic__) — if anything goes wrong,
  // the optimistic placeholder would be the only assistant bubble
  // visible, which would mask a regression.
  const restoredBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(restoredBubble).toContainText('list the files', {
    timeout: 5_000,
  });
  // Stable — wait an additional 200ms then re-read to confirm the text
  // didn't reappear-then-disappear (e.g. an interleaving bug between
  // replay and live tail). Not a perf-sensitive wait.
  await page.waitForTimeout(200);
  const postReloadText = (await restoredBubble.textContent())?.trim() ?? '';
  expect(postReloadText.length).toBeGreaterThan(0);

  // No POST /api/sessions fired during reload — GET-only restore.
  expect(sessionPostsAfterReload).toEqual([]);

  // Composer settled to Ready — no spurious channel_lost RunError
  // overrode the reducer's correct end-state.
  await expect(page.locator('.composer-status span').first()).toHaveText(
    'Ready',
    { timeout: 5_000 },
  );

  // No console errors on the restore path. (Existing tests tolerate the
  // 409 noise from StrictMode double-mount; restore via GET is a single
  // request so no 409 path applies, but the helper filter is harmless.)
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('reload on a brand-new session (no turn yet) shows no messages and Ready composer', async ({
  page,
}) => {
  // Edge case: empty JSONL (no agui_event lines yet — only the
  // `session_started` housekeeping line). The route falls through to
  // the synthetic `RunStarted{session-init}` path so the reducer's
  // session-init carve-out lands the composer in Ready WITHOUT any
  // messages rendered.
  await page.goto('/');
  const sessionCode = page.locator('.shell-session code');
  await expect(sessionCode).not.toHaveText('(creating…)', { timeout: 10_000 });

  await page.reload();

  // Composer is Ready, no messages.
  await expect(page.locator('.composer-status span').first()).toHaveText(
    'Ready',
    { timeout: 5_000 },
  );
  // The default empty state shows a hint paragraph, not any bubble.
  const bubbles = page.locator(
    '.bubble.bubble-assistant:not([data-message-id^="__optimistic"]), .bubble.bubble-user',
  );
  expect(await bubbles.count()).toBe(0);
});
