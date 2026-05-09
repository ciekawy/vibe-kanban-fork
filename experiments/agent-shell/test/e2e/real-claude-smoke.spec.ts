import { execSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { cleanBackend, isExpected409Noise } from './_helpers';

// ESM equivalent of `__dirname`. Playwright loads spec files as ES
// modules under tsx, so `__dirname` is undefined at runtime.
const HERE = dirname(fileURLToPath(import.meta.url));

// VIB-112 — opt-in real-Claude smoke. Drives a single short turn through
// the UI against the real `claude` CLI (no fixture). Default
// `bun run test:e2e` skips this; run with `AGENT_SHELL_E2E_REAL_CLAUDE=1`
// (typically via `bun run test:e2e:real`).
//
// The spec is also self-skipping when the `claude` binary is not on PATH
// — the smoke is a verification-confidence step, not a CI gate, and a
// missing binary should produce a clear skip reason rather than a cryptic
// EACCES/ENOENT failure deep inside Bun.spawn.

const RUN_REAL = !!process.env.AGENT_SHELL_E2E_REAL_CLAUDE;

function isClaudeOnPath(): boolean {
  const bin = process.env.CLAUDE_BIN ?? 'claude';
  try {
    execSync(`command -v ${bin}`, { stdio: 'ignore', shell: '/bin/sh' });
    return true;
  } catch {
    return false;
  }
}

test.describe('real claude smoke (opt-in)', () => {
  test.skip(!RUN_REAL, 'Set AGENT_SHELL_E2E_REAL_CLAUDE=1 to run.');
  test.skip(
    RUN_REAL && !isClaudeOnPath(),
    'CLAUDE_BIN / `claude` not on PATH — install the Claude CLI to enable.',
  );

  // Allow a generous overall budget — a real `claude` round-trip can take
  // 20–40s end to end depending on the model and network. The per-step
  // expects below tighten that for individual milestones.
  test.setTimeout(90_000);

  test('a real claude turn round-trips through the UI', async ({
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

    // Capture the backend-issued session id from the POST /api/sessions
    // response so the post-test hook can locate the JSONL log on disk and
    // attach it to the report.
    let capturedSessionId: string | undefined;
    page.on('response', (res) => {
      if (res.request().method() !== 'POST') return;
      try {
        const url = new URL(res.url());
        if (url.pathname !== '/api/sessions') return;
      } catch {
        return;
      }
      void res
        .json()
        .then((body) => {
          if (
            body &&
            typeof (body as { session_id?: unknown }).session_id === 'string'
          ) {
            capturedSessionId = (body as { session_id: string }).session_id;
          }
        })
        .catch(() => undefined);
    });

    await page.goto('/');

    // Wait for the runtime to bind a session before driving input.
    const sessionCode = page.locator('.shell-session code');
    await expect(sessionCode).not.toHaveText('(creating…)', {
      timeout: 10_000,
    });

    const sendBtn = page.getByRole('button', { name: 'Send' });
    await expect(sendBtn).toBeVisible({ timeout: 5_000 });

    const textarea = page.getByRole('textbox');
    const prompt = 'reply with the single word: ok';
    await textarea.fill(prompt);
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    // User bubble lands quickly via the SSE round-trip.
    const userBubble = page.locator('.bubble.bubble-user').first();
    await expect(userBubble).toBeVisible({ timeout: 2_000 });
    await expect(userBubble).toContainText(prompt);

    // Stop button replaces Send while the run is in flight.
    const stopBtn = page.getByRole('button', { name: 'Stop' });
    await expect(stopBtn).toBeVisible({ timeout: 5_000 });

    // Real assistant bubble (NOT the optimistic placeholder) renders text.
    const assistantBubble = page
      .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
      .first();
    await expect(assistantBubble).toBeVisible({ timeout: 60_000 });
    // Don't assert exact content — the model's reply is non-deterministic.
    // Word-character match confirms text actually streamed in.
    await expect(assistantBubble).toContainText(/\w+/, { timeout: 60_000 });

    // Run terminates — Send re-enabled, Stop hidden.
    await expect(sendBtn).toBeVisible({ timeout: 60_000 });
    await expect(stopBtn).toBeHidden();

    // No error annotation on the bubble.
    await expect(assistantBubble.locator('.bubble-error')).toHaveCount(0);

    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);

    // Attach the captured JSONL session log to the report so a reviewer
    // can scrub the AG-UI tape post-mortem without re-driving the demo.
    // The path mirrors `env.sessionDir` resolution in `server/env.ts`:
    // `<repo-root>/experiments/agent-shell/.sessions/<id>.jsonl`. This
    // spec lives at `experiments/agent-shell/test/e2e/`, so two `..` get
    // us back to the experiment root.
    if (capturedSessionId) {
      const sessionsDir =
        process.env.AGENT_SHELL_SESSION_DIR ??
        resolve(HERE, '..', '..', '.sessions');
      const logPath = resolve(sessionsDir, `${capturedSessionId}.jsonl`);
      try {
        await testInfo.attach('session.jsonl', {
          path: logPath,
          contentType: 'application/x-ndjson',
        });
      } catch (err) {
        // Don't fail the test on attachment problems — the assertions
        // above already proved the round-trip worked. Log so the
        // reviewer notices the missing artifact in the report.
        console.warn(
          `[real-claude-smoke] could not attach session.jsonl from ${logPath}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  });
});
