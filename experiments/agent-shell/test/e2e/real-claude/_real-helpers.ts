// Shared helpers for the gated `real-claude/*.spec.ts` suite (VIB-133).
//
// The four specs in this directory drive the real `claude` CLI through
// user-visible flows that mocked fixtures cannot reproduce: multi-turn
// session reuse (regression for B2), reload + history restore (B3),
// cancel mid-stream, and long-running streams (B1's 10s SSE-idle bug).
//
// All helpers here assume `AGENT_SHELL_E2E_REAL_CLAUDE=1` and a working
// `claude` binary on PATH. Specs guard with `test.skip` so a missing
// binary or env produces a clean skip rather than a deep ENOENT.

import { execSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, TestInfo } from '@playwright/test';

// ESM equivalent of `__dirname`. Playwright loads spec/helper files as ES
// modules under tsx, so `__dirname` is undefined at runtime.
const HERE = dirname(fileURLToPath(import.meta.url));

export const RUN_REAL = !!process.env.AGENT_SHELL_E2E_REAL_CLAUDE;

export function isClaudeOnPath(): boolean {
  const bin = process.env.CLAUDE_BIN ?? 'claude';
  try {
    execSync(`command -v ${bin}`, { stdio: 'ignore', shell: '/bin/sh' });
    return true;
  } catch {
    return false;
  }
}

// Returns the on-disk path of the JSONL session log for `sessionId`,
// matching `env.sessionDir` resolution in `server/env.ts`. The helper
// lives at `experiments/agent-shell/test/e2e/real-claude/`, so three `..`
// reach the experiment root.
export function sessionLogPath(sessionId: string): string {
  const sessionsDir =
    process.env.AGENT_SHELL_SESSION_DIR ??
    resolve(HERE, '..', '..', '..', '.sessions');
  return resolve(sessionsDir, `${sessionId}.jsonl`);
}

// Subscribes to POST `/api/sessions` responses and exposes the captured
// session_id via `current()`. Must be installed BEFORE `page.goto('/')`
// or the response listener won't see the create round-trip.
export function captureSessionId(page: Page): { current: () => string | undefined } {
  let sessionId: string | undefined;
  page.on('response', (res) => {
    if (res.request().method() !== 'POST') return;
    try {
      if (new URL(res.url()).pathname !== '/api/sessions') return;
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
          sessionId = (body as { session_id: string }).session_id;
        }
      })
      .catch(() => undefined);
  });
  return { current: () => sessionId };
}

// Generic poller: retries `fn` until it returns a defined value or the
// deadline passes. One final call after the deadline so a slow-on-the-
// last-tick filesystem still has a chance to land.
export async function pollFor<T>(
  fn: () => Promise<T | undefined>,
  timeoutMs: number,
  intervalMs = 100,
): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return fn();
}

export interface TurnSummary {
  kind: 'turn_summary';
  runId: string;
  had_thinking: boolean;
  had_tool_calls: boolean;
  output_text_chars: number;
}

// Reads JSONL session log; returns the LAST `turn_summary` line (or
// undefined). "Last" matters when a session ran multiple turns.
export async function readTurnSummary(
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
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed.kind === 'turn_summary') {
        last = parsed as unknown as TurnSummary;
      }
    } catch {
      /* skip */
    }
  }
  return last;
}

// Polls `readTurnSummary` until a `turn_summary` line lands or the
// timeout passes. The route layer appends the summary AFTER the
// run-finished AG-UI event the UI reacts to — there's a small window
// where a test sees terminal UI before the log line lands.
export async function pollTurnSummary(
  logPath: string,
  timeoutMs: number,
): Promise<TurnSummary | undefined> {
  return pollFor(() => readTurnSummary(logPath), timeoutMs);
}

// Reads JSONL session log; returns ALL lines whose `kind` matches.
// Used by the cancel spec to assert `session_cancelled` landed on disk.
export async function readJsonlLinesByKind(
  logPath: string,
  kind: string,
): Promise<Array<Record<string, unknown>>> {
  let raw: string;
  try {
    raw = await readFile(logPath, 'utf-8');
  } catch {
    return [];
  }
  const out: Array<Record<string, unknown>> = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed.kind === kind) out.push(parsed);
    } catch {
      /* skip */
    }
  }
  return out;
}

// Attaches the JSONL session log to the Playwright HTML report. Logs a
// warning instead of failing — the spec's primary assertions already
// proved the round-trip; a missing artifact is reviewer-observable
// noise, not a test failure.
//
// Callers should attach AFTER the JSONL-polling assertions (when any),
// so the snapshot in the report is consistent with what the assertions
// observed — see VIB-114's note on mid-flush snapshots.
export async function attachSessionLog(
  testInfo: TestInfo,
  sessionId: string | undefined,
  tag: string,
): Promise<void> {
  if (!sessionId) return;
  const logPath = sessionLogPath(sessionId);
  try {
    await testInfo.attach('session.jsonl', {
      path: logPath,
      contentType: 'application/x-ndjson',
    });
  } catch (err) {
    console.warn(
      `[${tag}] could not attach session.jsonl from ${logPath}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
