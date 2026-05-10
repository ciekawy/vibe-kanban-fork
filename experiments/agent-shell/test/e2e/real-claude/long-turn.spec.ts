import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from '../_helpers';
import {
  RUN_REAL,
  attachSessionLog,
  isClaudeOnPath,
  pollTurnSummary,
  sessionLogPath,
} from './_real-helpers';

// VIB-133 / regression for B1 (Bun SSE 10s idleTimeout dropping
// long-thinking turns).
//
// Drives a multi-step reasoning prompt at `CLAUDE_EFFORT=high` (set on
// the realServer in `playwright.config.ts`). At high effort the model
// emits thinking tokens for >15s before the first text content — pre-B1
// fix this exceeded Bun's default SSE idle timeout (10s) and the stream
// terminated mid-thinking, surfacing as `incomplete{error}` in the UI.
//
// The assertion shape is "the run completes cleanly with non-empty
// output_text_chars in the JSONL turn_summary". If B1 regresses, the
// turn either errors out or the output_text_chars stays at 0 because no
// text tokens ever made it past the early-dropped stream.

test.describe('real-claude long turn (SSE liveness)', () => {
  test.skip(!RUN_REAL, 'Set AGENT_SHELL_E2E_REAL_CLAUDE=1 to run.');
  test.skip(
    RUN_REAL && !isClaudeOnPath(),
    'CLAUDE_BIN / `claude` not on PATH — install the Claude CLI to enable.',
  );

  // 3 minutes — at high effort the Krakow/Warsaw shape can take 30-60s
  // to complete; assertion timeouts inside use 120_000 individually.
  test.setTimeout(180_000);

  test('a >15s reasoning turn at CLAUDE_EFFORT=high streams to completion without dropping', async ({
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

    await page.goto('/');

    const sessionCode = page.locator('.shell-session code');
    await expect(sessionCode).not.toHaveText('(creating…)', {
      timeout: 10_000,
    });
    const sessionId = (await sessionCode.textContent())?.trim() ?? '';
    expect(sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const sendBtn = page.getByRole('button', { name: 'Send' });
    const stopBtn = page.getByRole('button', { name: 'Stop' });
    const textarea = page.getByRole('textbox');
    const realAssistant = page
      .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
      .first();

    // Hard reasoning prompt — multi-step, requires several distinct
    // computations and a self-check pass. At CLAUDE_EFFORT=high this
    // reliably stays in the thinking phase for >15s before the first
    // text content streams. (The two-train shape is the same one VIB-114
    // uses — well-rehearsed and known to elicit thinking tokens.)
    const prompt = [
      'Solve this step by step. Think carefully and consider multiple approaches before settling on the answer.',
      'A train leaves Krakow at 3 PM going 60 km/h; another leaves Warsaw at 4 PM going 80 km/h on the same track.',
      'Distance Warsaw–Krakow is 295 km.',
      '(1) Where and when do they meet?',
      '(2) Show ALL your reasoning, including unit conversions and at least two interpretations of "same track".',
      '(3) Then double-check by computing the answer two different ways and reconcile.',
    ].join(' ');
    await textarea.fill(prompt);
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    // Stop visible = run accepted by the backend. Generous timeout
    // because at high effort even RunStarted can take a beat to land.
    await expect(stopBtn).toBeVisible({ timeout: 30_000 });

    // Real assistant bubble eventually materialises — first content
    // crossing the SSE channel proves the stream is alive. Pre-B1 fix
    // this would never arrive: Bun closed the connection at the 10s
    // idle mark while the model was still emitting thinking deltas
    // (server-side; not yet visible to the client).
    await expect(realAssistant).toBeVisible({ timeout: 120_000 });
    await expect(realAssistant).toContainText(/\w+/, { timeout: 120_000 });

    // Run terminates cleanly.
    await expect(stopBtn).toBeHidden({ timeout: 120_000 });
    await expect(sendBtn).toBeVisible();
    await expect(realAssistant.locator('.bubble-error')).toHaveCount(0);

    // JSONL turn_summary — the canonical signal that the route's finally
    // block ran (i.e. the turn completed naturally rather than aborting
    // mid-stream). `output_text_chars > 0` rules out the
    // SSE-dropped-mid-thinking failure mode.
    const logPath = sessionLogPath(sessionId);
    const summary = await pollTurnSummary(logPath, 10_000);

    // Attach AFTER the poll so the artifact reflects the asserted
    // on-disk state (avoids the mid-flush stale-snapshot trap).
    await attachSessionLog(testInfo, sessionId, 'long-turn');

    expect(summary, `no turn_summary line in ${logPath}`).toBeDefined();
    expect(
      summary?.output_text_chars,
      'expected output_text_chars > 0 — proves text tokens streamed',
    ).toBeGreaterThan(0);

    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
  });
});
