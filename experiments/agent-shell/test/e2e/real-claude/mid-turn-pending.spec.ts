import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from '../_helpers';
import {
  RUN_REAL,
  attachSessionLog,
  isClaudeOnPath,
  pollFor,
  readJsonlLinesByKind,
  sessionLogPath,
} from './_real-helpers';

// VIB-151 — real-CLI smoke variant of the soft mid-turn interrupt suite.
//
// The mocked deliver/cancel/multiple specs cover the reducer + UI contract
// against a paced fixture. This spec drives a real `claude` CLI through
// the same flow to catch:
//   • the route's `/pending` enqueue racing with the live SSE channel
//   • the wrapper's drain step actually opening turn 2 against a real
//     subprocess (not just appending to a single growing fixture bubble)
//   • the JSONL `mid_turn_drained` line landing on disk
//
// We don't depend on exact assistant content (real LLM output is
// non-deterministic). The contract here is the lifecycle: pending row
// appears → boundary drains → new user bubble exists with the
// `[USER MID-TURN]` prefix → JSONL records the drain.

test.describe('real-claude soft mid-turn interrupt', () => {
  test.skip(!RUN_REAL, 'Set AGENT_SHELL_E2E_REAL_CLAUDE=1 to run.');
  test.skip(
    RUN_REAL && !isClaudeOnPath(),
    'CLAUDE_BIN / `claude` not on PATH — install the Claude CLI to enable.',
  );

  test.setTimeout(180_000);

  test('mid-turn pending → drain at boundary against real CLI', async ({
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

    const sendBtn = page.getByTestId('composer-send');
    const stopBtn = page.getByRole('button', { name: 'Stop' });
    const textarea = page.getByRole('textbox');
    const pendingBanner = page.getByTestId('pending-banner');
    const userBubbles = page.locator('.bubble.bubble-user');

    // ── Turn 1 — a reasoning-heavy prompt so we have a real mid-turn
    //          window in which to type a pending message. Same shape as
    //          the cancel-mid-turn spec for predictability.
    await textarea.fill(
      'Solve this step by step: a hiker descends 1200m over 3 hours; how much altitude per hour? Show your reasoning.',
    );
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    await expect(stopBtn).toBeVisible({ timeout: 30_000 });
    await expect(sendBtn).toHaveAttribute('data-mode', 'pending', {
      timeout: 5_000,
    });

    // ── Mid-turn — type a pending entry. We're still pre-content (or
    //          mid-thinking) so the buffer has time to land before turn 1
    //          ends. The banner appears once `MidTurnPending` is delivered
    //          via SSE.
    await textarea.fill(
      'Also tell me the altitude per minute in your final answer.',
    );
    await sendBtn.click();
    await expect(pendingBanner).toHaveAttribute('data-pending-count', '1', {
      timeout: 5_000,
    });

    // ── Boundary — wait for turn 1 to complete naturally. Real LLM
    //          turns take seconds-to-minutes; the drain triggers when
    //          turn 1 finishes successfully.
    //
    //          Drain signal: pending count → 0 + a second user bubble
    //          appears. We tolerate a wide wall-clock budget here
    //          (turn 1 + turn 2 against a real model can take 60s+).
    await expect(pendingBanner).toHaveAttribute('data-pending-count', '0', {
      timeout: 90_000,
    });
    await expect(userBubbles).toHaveCount(2, { timeout: 30_000 });
    const drained = userBubbles.nth(1);
    await expect(drained).toContainText('[USER MID-TURN]');
    await expect(drained).toContainText('altitude per minute');

    // ── JSONL — `mid_turn_drained` lifecycle line. Poll because the
    //          append is async with the SSE event delivery.
    const logPath = sessionLogPath(sessionId);
    const drainedLines = await pollFor(async () => {
      const lines = await readJsonlLinesByKind(logPath, 'mid_turn_drained');
      return lines.length > 0 ? lines : undefined;
    }, 10_000);

    await attachSessionLog(testInfo, sessionId, 'mid-turn-pending');

    expect(
      drainedLines,
      `no mid_turn_drained line in ${logPath}`,
    ).toBeDefined();
    expect(drainedLines!.length).toBeGreaterThan(0);

    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
  });
});
