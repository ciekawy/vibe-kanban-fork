// Shared e2e helpers. The agent-shell backend keeps a single in-memory
// session at a time; if a prior test left one alive, the next test would
// adopt it via the 409 response and replay a stale `lastRunStarted` —
// flipping `isRunning=true` on mount and hiding the Send button.
//
// `cleanBackend` issues a best-effort DELETE for any active session so
// each test starts with a fresh slot.

import type { APIRequestContext, ConsoleMessage, Page } from "@playwright/test";

// React.StrictMode double-runs effects in dev, which means the runtime hook
// POSTs `/api/sessions` twice on mount. The second one returns 409 (the
// app handles it by adopting the existing id) but the browser still logs
// "Failed to load resource: 409 (Conflict)" to the console. That's expected
// dev-mode noise — filter it from the strict no-console-errors gate.
export function isExpected409Noise(msg: ConsoleMessage): boolean {
  return (
    msg.type() === "error" && /Failed to load resource.*409/.test(msg.text())
  );
}

export async function cleanBackend(
  request: APIRequestContext,
  baseURL: string,
): Promise<void> {
  // POST /api/sessions returns either 201 (created) or 409 with the
  // existing session_id. Either way we get an id we can DELETE.
  const probe = await request.post(`${baseURL}/api/sessions`, {
    data: { cwd: "/tmp" },
    headers: { "content-type": "application/json" },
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
      .delete(`${baseURL}/api/sessions/${sessionId}`, {
        failOnStatusCode: false,
      })
      .catch(() => undefined);
  }
}

// VIB-183 — open the collapsible chrome so the CwdBanner / RuntimeSelector
// are reachable. Idempotent: if the chrome is already expanded (because
// the user's stored preference is open, OR `cwdMissing` forced it open),
// this is a no-op. Tests that need to interact with the cwd / runtime
// selector banners should call this before locating those elements.
export async function expandChrome(page: Page): Promise<void> {
  const toggle = page.getByTestId("chrome-expand-toggle");
  const expanded = await toggle.getAttribute("aria-expanded");
  if (expanded === "true") return;
  await toggle.click();
  // The expanded region carries its own testid; wait for it to land
  // so a subsequent click-on-Change-button doesn't race the render.
  await page.getByTestId("shell-chrome-expanded").waitFor({ state: "visible" });
}

// VIB-183 — expand the collapsed pending-banner so individual rows + the
// Cancel button are reachable. Idempotent. The pending banner only
// exists in the DOM when there's at least one pending entry; callers
// should wait for `data-pending-count >= 1` first.
export async function expandPending(page: Page): Promise<void> {
  const expand = page.getByTestId("pending-banner-expand");
  const expanded = await expand.getAttribute("aria-expanded");
  if (expanded === "true") return;
  await expand.click();
}
