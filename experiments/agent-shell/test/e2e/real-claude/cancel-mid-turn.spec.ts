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

// VIB-133 — real-CLI cancel mid-turn coverage.
//
// The mocked `cancel.spec.ts` covers reducer / UI cancel handling
// against the success fixture, but it can't drive a real `claude` PID
// through the route's `s.activeProc.cancel()` path. This spec exercises
// the real-CLI cancel: prompt → wait for Stop visible → assert no
// content arrived yet (pre-content guard, per VIB-124's causation
// finding) → click Stop → verify UI returns to ready and the JSONL log
// has a `session_cancelled` line.
//
// Why a `session_cancelled` JSONL assertion (vs a UI-only one): the
// route emits `session_cancelled` synchronously on the cancel path
// (`server/routes.ts`), then the emitter's `cancel()` produces the
// `Custom{run_cancelled}` + `RunFinished{cancelled}` AG-UI events.
// Asserting on the JSONL line proves the CANCEL ROUTE was reached, not
// just that the UI's local state-machine flipped — which would also
// happen if the SSE channel dropped for any other reason.

test.describe('real-claude cancel mid-turn', () => {
  test.skip(!RUN_REAL, 'Set AGENT_SHELL_E2E_REAL_CLAUDE=1 to run.');
  test.skip(
    RUN_REAL && !isClaudeOnPath(),
    'CLAUDE_BIN / `claude` not on PATH — install the Claude CLI to enable.',
  );

  test.setTimeout(120_000);

  test('Stop click before any assistant content cancels the run end-to-end', async ({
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
    const realAssistant = page.locator(
      '.bubble.bubble-assistant:not([data-message-id^="__optimistic"])',
    );

    // A reasoning-heavy prompt — same shape as VIB-114's thinking spec.
    // The first content tokens land seconds into the run, so there's a
    // real pre-content window for the Stop click.
    const prompt =
      'Solve this step by step: A train leaves Krakow at 3 PM going 60 km/h; another leaves Warsaw at 4 PM going 80 km/h on the same track. Where do they meet? Show your reasoning.';
    await textarea.fill(prompt);
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    // Stop visible = run accepted, RunStarted has landed via SSE.
    await expect(stopBtn).toBeVisible({ timeout: 30_000 });

    // Pre-content guard (VIB-124 finding): asserts no real assistant
    // bubble exists at click time, so the cancel cannot be confused with
    // "the run finished naturally before the click landed". `toHaveCount`
    // is a snapshot — if a token arrives between this line and the click
    // we'll see a flake; the budget is in our favour because real Claude
    // takes seconds to first content.
    await expect(realAssistant).toHaveCount(0);

    await stopBtn.click();

    // UI returns to ready: Stop hidden, Send back. Send stays disabled
    // because the textarea is now empty (the send action consumed it);
    // re-fill before asserting `enabled`. See CLAUDE.md "Send button has
    // multiple disable causes".
    await expect(stopBtn).toBeHidden({ timeout: 10_000 });
    await expect(sendBtn).toBeVisible({ timeout: 10_000 });
    await textarea.fill('hi');
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });

    // JSONL — `session_cancelled` line emitted by the cancel route. Poll
    // because the log append is async with the route response. 10s is
    // plenty for the `await s.log.append({...})` to reach disk.
    const logPath = sessionLogPath(sessionId);
    const cancelLines = await pollFor(async () => {
      const lines = await readJsonlLinesByKind(logPath, 'session_cancelled');
      return lines.length > 0 ? lines : undefined;
    }, 10_000);

    // Attach AFTER the poll so the artifact in the HTML report reflects
    // the same on-disk state the assertion ran against. Without this
    // ordering, Playwright could snapshot the file mid-flush and ship a
    // stale artifact (no `session_cancelled` line) even on a green run.
    await attachSessionLog(testInfo, sessionId, 'cancel-mid-turn');

    expect(
      cancelLines,
      `no session_cancelled line in ${logPath}`,
    ).toBeDefined();
    expect(cancelLines!.length).toBeGreaterThan(0);

    // Optional sanity: the bubble that did materialise (the emitter's
    // open assistant block at cancel time, if any) should NOT be flagged
    // as `incomplete{error}` — cancel is a clean terminal, not an error.
    // We tolerate `(cancelled)` annotations or no bubble at all (cancel
    // raced ahead of the assistant's first content).
    await expect(
      page.locator('.bubble.bubble-assistant .bubble-error'),
    ).toHaveCount(0);

    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
  });
});
