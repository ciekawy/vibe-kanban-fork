// Shared e2e helpers. The agent-shell backend keeps a single in-memory
// session at a time; if a prior test left one alive, the next test would
// adopt it via the 409 response and replay a stale `lastRunStarted` —
// flipping `isRunning=true` on mount and hiding the Send button.
//
// `cleanBackend` issues a best-effort DELETE for any active session so
// each test starts with a fresh slot.

import type { APIRequestContext, ConsoleMessage } from '@playwright/test';

// React.StrictMode double-runs effects in dev, which means the runtime hook
// POSTs `/api/sessions` twice on mount. The second one returns 409 (the
// app handles it by adopting the existing id) but the browser still logs
// "Failed to load resource: 409 (Conflict)" to the console. That's expected
// dev-mode noise — filter it from the strict no-console-errors gate.
export function isExpected409Noise(msg: ConsoleMessage): boolean {
  return (
    msg.type() === 'error' &&
    /Failed to load resource.*409/.test(msg.text())
  );
}

export async function cleanBackend(
  request: APIRequestContext,
  baseURL: string,
): Promise<void> {
  // POST /api/sessions returns either 201 (created) or 409 with the
  // existing session_id. Either way we get an id we can DELETE.
  const probe = await request.post(`${baseURL}/api/sessions`, {
    data: { cwd: '/tmp' },
    headers: { 'content-type': 'application/json' },
    failOnStatusCode: false,
  });
  let sessionId: string | undefined;
  try {
    const body = (await probe.json()) as { session_id?: string };
    sessionId = body.session_id;
  } catch {
    /* not JSON — give up, the test will still try */
  }
  if (sessionId) {
    await request
      .delete(`${baseURL}/api/sessions/${sessionId}`, { failOnStatusCode: false })
      .catch(() => undefined);
  }
}
