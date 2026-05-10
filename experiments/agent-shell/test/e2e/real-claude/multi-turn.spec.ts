import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from '../_helpers';
import {
  RUN_REAL,
  attachSessionLog,
  captureSessionId,
  isClaudeOnPath,
} from './_real-helpers';

// VIB-133 / regression for B2 (Claude session-id resume bug).
//
// Drives two consecutive turns through the real `claude` CLI. The second
// turn re-invokes `claude` with `--resume <session_id>`; pre-fix this
// errored with "Session ID already in use" because the resume call passed
// the wrong id (the previous Claude internal id, not the current one).
// After the fix the second turn renders a normal assistant bubble.
//
// The B4 indicator regression (indicator stuck on visible after the
// second turn ends) is implicitly covered: assertions wait for `Stop` to
// disappear after both turns, which only happens when `isRunning` flips
// back to `false` cleanly.
//
// Skipped unless `AGENT_SHELL_E2E_REAL_CLAUDE=1` AND `claude` is on PATH.

test.describe('real-claude multi-turn', () => {
  test.skip(!RUN_REAL, 'Set AGENT_SHELL_E2E_REAL_CLAUDE=1 to run.');
  test.skip(
    RUN_REAL && !isClaudeOnPath(),
    'CLAUDE_BIN / `claude` not on PATH — install the Claude CLI to enable.',
  );

  test.setTimeout(120_000);

  test('two consecutive turns reuse the same session without a session-id conflict', async ({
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

    const sessionRef = captureSessionId(page);

    await page.goto('/');

    const sessionCode = page.locator('.shell-session code');
    await expect(sessionCode).not.toHaveText('(creating…)', {
      timeout: 10_000,
    });

    const sendBtn = page.getByRole('button', { name: 'Send' });
    const stopBtn = page.getByRole('button', { name: 'Stop' });
    const textarea = page.getByRole('textbox');
    const realAssistant = page.locator(
      '.bubble.bubble-assistant:not([data-message-id^="__optimistic"])',
    );

    // ── Turn 1 ────────────────────────────────────────────────────────
    await textarea.fill('what is 2+2');
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    // Wait for the first real assistant bubble to render.
    await expect(realAssistant.first()).toBeVisible({ timeout: 60_000 });
    await expect(realAssistant.first()).toContainText(/\w+/, {
      timeout: 60_000,
    });

    // Run terminates — Stop hidden, Send back.
    await expect(stopBtn).toBeHidden({ timeout: 60_000 });
    await expect(sendBtn).toBeVisible({ timeout: 60_000 });

    // ── Turn 2 ────────────────────────────────────────────────────────
    // After completion the textarea is empty and Send is therefore
    // disabled (empty-text branch). Re-fill before asserting `enabled`
    // — see CLAUDE.md "Send button has multiple disable causes".
    await textarea.fill('what about 3+3');
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    // Pre-fix, Turn 2 fails with the "Session ID already in use" stderr
    // and the assistant bubble never gets past the optimistic
    // placeholder. Asserting `count = 2` proves both turns rendered a
    // real assistant message.
    await expect(realAssistant).toHaveCount(2, { timeout: 60_000 });
    await expect(realAssistant.nth(1)).toContainText(/\w+/, {
      timeout: 60_000,
    });

    // No bubble-error annotations on either turn — proves the resume
    // didn't surface as an `incomplete{error}` either.
    await expect(realAssistant.nth(0).locator('.bubble-error')).toHaveCount(0);
    await expect(realAssistant.nth(1).locator('.bubble-error')).toHaveCount(0);

    // Run terminates again.
    await expect(stopBtn).toBeHidden({ timeout: 60_000 });

    // No "Session ID already in use" or any other unexpected console
    // errors. Filter the assertion message to surface the offending
    // string when this fails — historically this was the canary for B2.
    const sessionConflict = consoleErrors.filter((t) =>
      /session id already in use/i.test(t),
    );
    expect(
      sessionConflict,
      `unexpected session-id-conflict errors:\n${sessionConflict.join('\n')}`,
    ).toEqual([]);
    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);

    await attachSessionLog(testInfo, sessionRef.current(), 'multi-turn');
  });
});
