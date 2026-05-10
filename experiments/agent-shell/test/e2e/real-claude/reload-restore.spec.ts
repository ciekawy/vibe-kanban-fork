import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from '../_helpers';
import { RUN_REAL, attachSessionLog, isClaudeOnPath } from './_real-helpers';

// VIB-133 / regression for B3 (history replay on reload).
//
// Drives a turn through the real `claude` CLI, reloads the page, and
// asserts the URL / session id are preserved AND the assistant bubble
// from the first turn is restored AND a follow-up turn still runs.
//
// Pre-fix the reload silently spawned a new session, dropping the
// previous turn's history — equivalent to data loss from the user's
// perspective. The assertion suite here would have caught it.
//
// The mocked session-restore.spec.ts covers the same surface against the
// success fixture, but it can't exercise the real CLI's resume path; B3
// only manifested with a real `claude --resume` round-trip.

test.describe('real-claude reload + restore', () => {
  test.skip(!RUN_REAL, 'Set AGENT_SHELL_E2E_REAL_CLAUDE=1 to run.');
  test.skip(
    RUN_REAL && !isClaudeOnPath(),
    'CLAUDE_BIN / `claude` not on PATH — install the Claude CLI to enable.',
  );

  test.setTimeout(120_000);

  test('reload preserves session id, restores history, and supports a new turn', async ({
    page,
    request,
    baseURL,
  }, testInfo) => {
    await cleanBackend(request, baseURL!);

    const consoleErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error' && !isExpected409Noise(m)) {
        consoleErrors.push(m.text());
      }
    });

    // Track every POST `/api/sessions` so we can prove the reload's
    // restore path is GET-only (per VIB-118 contract). The mocked
    // baseline (`session-restore.spec.ts`) makes the same assertion;
    // without it a regression that incorrectly POSTs on reload could
    // be masked by the backend's 409/adopt path — same id returned,
    // history still replays, follow-up turn still works — leaving the
    // DOM-side assertions green. (R1 review finding.)
    const sessionPosts: string[] = [];
    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      try {
        if (new URL(req.url()).pathname === '/api/sessions') {
          sessionPosts.push(req.url());
        }
      } catch {
        /* ignore — non-URL string */
      }
    });

    await page.goto('/');

    const sessionCode = page.locator('.shell-session code');
    await expect(sessionCode).not.toHaveText('(creating…)', {
      timeout: 10_000,
    });

    // Capture the bound session id from the header. This is the canonical
    // user-visible identity — what the URL bar will show, what reload
    // must preserve. Matches the UUID format used elsewhere in the suite.
    const firstId = (await sessionCode.textContent())?.trim() ?? '';
    expect(firstId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const sendBtn = page.getByRole('button', { name: 'Send' });
    const stopBtn = page.getByRole('button', { name: 'Stop' });
    const textarea = page.getByRole('textbox');
    const realAssistant = page.locator(
      '.bubble.bubble-assistant:not([data-message-id^="__optimistic"])',
    );

    // ── First turn ────────────────────────────────────────────────────
    const firstPrompt = 'reply with the single word: hello';
    await textarea.fill(firstPrompt);
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    await expect(realAssistant.first()).toBeVisible({ timeout: 60_000 });
    await expect(realAssistant.first()).toContainText(/\w+/, {
      timeout: 60_000,
    });
    await expect(stopBtn).toBeHidden({ timeout: 60_000 });

    // URL has been rewritten to `/sessions/<firstId>` (per VIB-118).
    await expect
      .poll(() => new URL(page.url()).pathname, { timeout: 5_000 })
      .toBe(`/sessions/${firstId}`);

    // ── Reload ────────────────────────────────────────────────────────
    // Snapshot the POST count BEFORE reload so we can isolate posts
    // that happened during/after restore from those during initial
    // create. (StrictMode double-mount can post twice on initial; only
    // the post-reload count must be zero.)
    const postsBeforeReload = sessionPosts.length;

    await page.reload();

    // Header binds back to the SAME id — restore worked, no fresh
    // create fired. Pre-B3 fix this could land on a brand-new id.
    await expect(sessionCode).toHaveText(firstId, { timeout: 10_000 });
    expect(new URL(page.url()).pathname).toBe(`/sessions/${firstId}`);

    // History replay: the first turn's user message AND assistant bubble
    // are visible after reload. (User bubbles also re-render from the
    // SSE replay on attach, so we assert both.)
    await expect(page.locator('.bubble.bubble-user').first()).toContainText(
      firstPrompt,
      { timeout: 10_000 },
    );
    await expect(realAssistant.first()).toBeVisible({ timeout: 10_000 });
    await expect(realAssistant.first()).toContainText(/\w+/);

    // Composer reaches "Ready" once the SSE replay's session-init
    // RunStarted is processed by the reducer's session-init carve-out
    // (matches session-restore.spec.ts pattern).
    await expect(page.locator('.composer-status span').first()).toHaveText(
      'Ready',
      { timeout: 10_000 },
    );

    // VIB-118 contract: restore is GET-only. Zero `POST /api/sessions`
    // calls landed BETWEEN the snapshot and "Ready". Asserting after
    // Ready (rather than immediately after reload) gives any racing
    // create-effect a chance to fire — if `restorePhase` ever flips
    // 'restoring' → 'done' on a non-404 path that ALSO triggers create,
    // we want to catch it here.
    const postsDuringRestore = sessionPosts.length - postsBeforeReload;
    expect(
      postsDuringRestore,
      `expected zero POST /api/sessions during restore; saw ${postsDuringRestore}`,
    ).toBe(0);

    // ── Follow-up turn after restore ──────────────────────────────────
    await textarea.fill('reply with the single word: world');
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    await expect(realAssistant).toHaveCount(2, { timeout: 60_000 });
    await expect(realAssistant.nth(1)).toContainText(/\w+/, {
      timeout: 60_000,
    });
    await expect(stopBtn).toBeHidden({ timeout: 60_000 });

    // No bubble-errors on either turn.
    await expect(realAssistant.nth(0).locator('.bubble-error')).toHaveCount(0);
    await expect(realAssistant.nth(1).locator('.bubble-error')).toHaveCount(0);

    // No console errors. (Filter to surface the message in the failure
    // banner — easier than scrolling Playwright's stdout for the trace.)
    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);

    await attachSessionLog(testInfo, firstId, 'reload-restore');
  });
});
