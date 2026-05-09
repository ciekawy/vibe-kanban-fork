import { execSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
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

  // VIB-114 — thinking-visibility verification. Drives a multi-step word
  // problem that reliably elicits thinking content blocks at non-trivial
  // effort levels, and asserts the assistant bubble renders BOTH a
  // `<ThinkingDetails>` block with non-empty content AND a final text
  // response. Run with `CLAUDE_EFFORT=high AGENT_SHELL_E2E_REAL_CLAUDE=1
  // bun run test:e2e:real`.
  //
  // The HTML report + attached session.jsonl serve as the user-reviewable
  // proof that streaming-thinking is wired end-to-end. `had_thinking:true`
  // in the JSONL `turn_summary` line is the parallel scriptable signal.
  test('a thinking-eliciting prompt streams thinking + final text', async ({
    page,
    request,
    baseURL,
  }, testInfo) => {
    await cleanBackend(request, baseURL!);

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

    const sessionCode = page.locator('.shell-session code');
    await expect(sessionCode).not.toHaveText('(creating…)', {
      timeout: 10_000,
    });

    const sendBtn = page.getByRole('button', { name: 'Send' });
    await expect(sendBtn).toBeVisible({ timeout: 5_000 });

    const textarea = page.getByRole('textbox');
    // Multi-step reasoning prompt — at higher effort levels Claude
    // models reliably emit `thinking_delta` blocks for this shape.
    const prompt =
      'Solve this step by step: A train leaves Krakow at 3 PM going 60 km/h; another leaves Warsaw at 4 PM going 80 km/h on the same track. Where do they meet? Show your reasoning.';
    await textarea.fill(prompt);
    await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
    await sendBtn.click();

    const assistantBubble = page
      .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
      .first();
    await expect(assistantBubble).toBeVisible({ timeout: 60_000 });

    // Thinking block — `<details class="thinking">` rendered by
    // `ThinkingDetails` once any `data-thinking` part lands. While the
    // run is in flight the block is force-expanded (per VIB-103 UX
    // rule), so the body content is in the DOM and assertable.
    const thinking = assistantBubble.locator('details.thinking');
    await expect(thinking).toBeVisible({ timeout: 60_000 });
    const thinkingBody = thinking.locator('.thinking-body');
    // Wait for at least one non-whitespace character — `\S+` matches
    // any printable token streamed in. Generous timeout because
    // thinking sometimes lands a few seconds after first paint.
    await expect(thinkingBody).toContainText(/\S+/, { timeout: 60_000 });

    // Run terminates cleanly.
    await expect(sendBtn).toBeVisible({ timeout: 60_000 });
    await expect(assistantBubble.locator('.bubble-error')).toHaveCount(0);

    // VIB-114 final-text + thinking confirmation via the JSONL
    // `turn_summary` line. The bubble-level regex assertion is unsafe
    // here: `<ThinkingDetails>`'s summary always renders the literal
    // word "Thinking", so a `\w+` match on the whole bubble would pass
    // even with zero final assistant text. Reading the route-emitted
    // `turn_summary` is the canonical scriptable signal — the same
    // line that's documented as the `grep had_thinking` confirmation
    // path in the issue body.
    expect(
      capturedSessionId,
      'session id was not captured from POST /api/sessions',
    ).toBeDefined();
    const sessionsDir =
      process.env.AGENT_SHELL_SESSION_DIR ??
      resolve(HERE, '..', '..', '.sessions');
    const logPath = resolve(sessionsDir, `${capturedSessionId}.jsonl`);

    // Poll for the `turn_summary` line. UI-idle (Send re-enabled,
    // Stop hidden) lands when the emitter finalises the run, but the
    // summary log line is appended after `turn_ended` in `runTurn`'s
    // `finally` block (`server/routes.ts`). On a slower FS / busier
    // event loop the test could observe completed UI before the
    // append lands. 10s is more than enough for the second `await
    // s.log.append({...})` to reach disk.
    const turnSummary = await pollTurnSummary(logPath, 10_000);

    // Attach AFTER the poll so the artifact in the HTML report
    // reflects the same on-disk state the assertions ran against.
    // If we attached before the poll, Playwright could snapshot the
    // file mid-flush and ship a stale artifact (no `turn_summary`
    // line) even when the test passes — leaving reviewers staring
    // at a report that disagrees with the assertion path.
    try {
      await testInfo.attach('session.jsonl', {
        path: logPath,
        contentType: 'application/x-ndjson',
      });
    } catch (err) {
      console.warn(
        `[real-claude-thinking] could not attach session.jsonl from ${logPath}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    expect(turnSummary, `no turn_summary line in ${logPath}`).toBeDefined();
    expect(turnSummary?.had_thinking, 'expected had_thinking:true').toBe(true);
    expect(
      turnSummary?.output_text_chars,
      'expected output_text_chars > 0 (final assistant text rendered)',
    ).toBeGreaterThan(0);
  });
});

interface TurnSummary {
  kind: 'turn_summary';
  runId: string;
  had_thinking: boolean;
  had_tool_calls: boolean;
  output_text_chars: number;
}

// Polls `readTurnSummary` until a `turn_summary` line is observed on
// disk or `timeoutMs` elapses. Necessary because the route layer
// appends the summary AFTER the run-finished AG-UI event that the UI
// reacts to — there's a real (small) window where the test sees
// terminal UI before the log line lands.
async function pollTurnSummary(
  logPath: string,
  timeoutMs: number,
): Promise<TurnSummary | undefined> {
  const deadline = Date.now() + timeoutMs;
  const intervalMs = 100;
  while (Date.now() < deadline) {
    const summary = await readTurnSummary(logPath);
    if (summary) return summary;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return readTurnSummary(logPath);
}

// Reads the JSONL session log and returns the LAST `turn_summary` entry.
// "Last" matters: a session may have multiple turns; the new test drives
// exactly one, but reading the most recent is the right default.
async function readTurnSummary(
  logPath: string,
): Promise<TurnSummary | undefined> {
  let raw: string;
  try {
    raw = await readFile(logPath, 'utf-8');
  } catch {
    return undefined;
  }
  let last: TurnSummary | undefined;
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (parsed.kind === 'turn_summary') {
      last = parsed as unknown as TurnSummary;
    }
  }
  return last;
}
