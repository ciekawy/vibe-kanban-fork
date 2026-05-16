import { expect, test } from "@playwright/test";
import { cleanBackend, expandChrome } from "./_helpers";

// VIB-131 — banner visibility regression. Pre-fix the banner only rendered
// when `cwdMissing` was true, so any user with a resolved cwd (URL,
// localStorage, env) lost the UI affordance to see/change it. The fix
// always renders the banner; when a cwd is set it shows a compact
// "cwd: <path> [Change]" row, when missing it shows the input form. These
// specs assert the new behavior end-to-end against the success-fixture
// webServer (which provides `VITE_AGENT_SHELL_CWD=/tmp` so the banner
// lands in the compact branch by default).

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test("compact mode: banner shows current cwd from VITE_AGENT_SHELL_CWD on /", async ({
  page,
}) => {
  // No URL `?cwd=`, no localStorage seed — the env-var path resolves cwd.
  await page.goto("/");

  // Wait for session to be created (so the runtime is fully settled, not
  // mid-restore; the banner derives off the resolved cwd not the session,
  // but this avoids interleaving with banner-mode flips at a re-render).
  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });

  // VIB-183 — the cwd banner lives behind the collapsible chrome. Open it
  // so the compact-mode row + Change affordance become reachable.
  await expandChrome(page);

  const banner = page.getByTestId("cwd-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute("data-mode", "compact");
  // Current cwd shown (env var sets `/tmp`).
  await expect(page.getByTestId("cwd-banner-current")).toHaveText("/tmp");
  // Change button is reachable.
  await expect(page.getByTestId("cwd-banner-change")).toBeVisible();
});

test("compact mode: ?cwd= URL value is reflected in the compact banner", async ({
  page,
}) => {
  await page.goto("/?cwd=/var/tmp");

  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });
  await expandChrome(page);

  await expect(page.getByTestId("cwd-banner")).toHaveAttribute(
    "data-mode",
    "compact",
  );
  await expect(page.getByTestId("cwd-banner-current")).toHaveText("/var/tmp");
});

test("Change toggles edit mode with current cwd pre-filled; Cancel returns to compact", async ({
  page,
}) => {
  await page.goto("/?cwd=/var/tmp");

  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });
  await expandChrome(page);

  await page.getByTestId("cwd-banner-change").click();

  const banner = page.getByTestId("cwd-banner");
  await expect(banner).toHaveAttribute("data-mode", "edit");

  // Input is pre-filled with the current cwd so user can edit, not retype.
  const input = page.getByLabel("Working directory");
  await expect(input).toBeVisible();
  await expect(input).toHaveValue("/var/tmp");

  // Save button label is "Save" in change-mode (vs "Use this cwd" when
  // setting initially); a Cancel button is also shown.
  await expect(page.getByRole("button", { name: "Save" })).toBeVisible();
  await expect(page.getByTestId("cwd-banner-cancel")).toBeVisible();

  // Cancel collapses back to compact, value unchanged.
  await page.getByTestId("cwd-banner-cancel").click();
  await expect(banner).toHaveAttribute("data-mode", "compact");
  await expect(page.getByTestId("cwd-banner-current")).toHaveText("/var/tmp");
});

test("409-adopt: banner reflects the existing session cwd, not the URL ?cwd=", async ({
  page,
  request,
  baseURL,
}) => {
  // Round-2 review fix (MAJOR): when a 409 is returned because another
  // tab/process already created a session with a *different* cwd, the
  // hook must read the actual cwd from GET /api/sessions/:id rather
  // than trusting the local value it tried to POST. Pre-fix the
  // compact banner would have shown the URL-derived cwd even though
  // the adopted session was bound to a different path — same class of
  // semantic-lie bug as round 1, just on a rarer path.

  // Seed an active session via direct API with cwd `/tmp` (skipping
  // the cleanBackend for this test only — beforeEach already ran but
  // we deliberately re-create here so the adopt path triggers).
  const create = await request.post(`${baseURL}/api/sessions`, {
    data: { cwd: "/tmp" },
    headers: { "content-type": "application/json" },
  });
  expect(create.status()).toBe(201);
  const { session_id: existingId } = (await create.json()) as {
    session_id: string;
  };

  // Now load the page with a *different* URL cwd. The page's POST
  // /api/sessions will 409 (a session already exists); the hook
  // adopts via the 409 body's session_id and follows up with a GET
  // to read the active cwd. The compact banner must show `/tmp`,
  // not `/var/tmp`.
  await page.goto("/?cwd=/var/tmp");

  const sessionCode = page.locator(".shell-session code");
  // Adopted id matches the seeded session.
  await expect(sessionCode).toHaveText(existingId, { timeout: 10_000 });
  await expandChrome(page);

  // Banner is in compact mode and reflects the existing session's cwd
  // (/tmp), NOT the URL value (/var/tmp). The pending hint surfaces
  // the URL-derived value as the savedCwd so the divergence is
  // visible — but the active label is the truth.
  const banner = page.getByTestId("cwd-banner");
  await expect(banner).toHaveAttribute("data-mode", "compact");
  await expect(page.getByTestId("cwd-banner-current")).toHaveText("/tmp");
  const pending = page.getByTestId("cwd-banner-pending");
  await expect(pending).toBeVisible();
  await expect(pending).toContainText("/var/tmp");
});

test("Save while a session exists keeps the active cwd visible and shows a pending hint until New session", async ({
  page,
}) => {
  // Round-1 review fix (MAJOR): prior behavior collapsed back to compact
  // mode showing the *saved* cwd as if it were active, which silently
  // lied about which cwd the running session was bound to. The fix
  // tracks `activeSessionCwd` separately in the hook and shows a pending
  // hint when the saved cwd diverges. This spec asserts the corrected
  // semantics end-to-end.
  await page.goto("/?cwd=/var/tmp");

  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });
  const firstId = (await sessionCode.textContent())?.trim() ?? "";
  await expandChrome(page);

  // Capture cwd values posted to /api/sessions. We reset this array
  // immediately before clicking "New session" so the assertion only
  // covers post-click traffic — otherwise the initial mount's POST
  // (cwd=/var/tmp) and a StrictMode-induced second POST would satisfy
  // a naive `.includes('/tmp')` check before the New-session click ever
  // happens. (Round-1 review fix #2: the prior assertion was a false
  // positive that would have passed even if the New-session round-trip
  // regressed.)
  const postedCwds: string[] = [];
  page.on("request", (req) => {
    if (req.method() !== "POST") return;
    const path = new URL(req.url()).pathname;
    if (path !== "/api/sessions") return;
    try {
      const body = JSON.parse(req.postData() ?? "{}") as { cwd?: string };
      if (typeof body.cwd === "string") postedCwds.push(body.cwd);
    } catch {
      /* ignore */
    }
  });

  // Open edit, type a new path, Save.
  await page.getByTestId("cwd-banner-change").click();
  const input = page.getByLabel("Working directory");
  await input.fill("/tmp");
  await page.getByRole("button", { name: "Save" }).click();

  // localStorage now reflects the saved value (matches CWD_STORAGE_KEY in
  // the runtime hook).
  const stored = await page.evaluate(() =>
    window.localStorage.getItem("agent-shell.cwd"),
  );
  expect(stored).toBe("/tmp");

  // Banner collapses back to compact, but the displayed cwd is still
  // `/var/tmp` (the active session's actual cwd) — NOT the just-saved
  // `/tmp`. The pending element surfaces the saved value with a "next"
  // label so the divergence is explicit.
  const banner = page.getByTestId("cwd-banner");
  await expect(banner).toHaveAttribute("data-mode", "compact");
  await expect(page.getByTestId("cwd-banner-current")).toHaveText("/var/tmp");
  const pending = page.getByTestId("cwd-banner-pending");
  await expect(pending).toBeVisible();
  await expect(pending).toContainText("/tmp");

  // The current session is still bound to the original cwd. To prove
  // the saved value applies on "New session", navigate to a fresh `/`
  // first so the URL `?cwd=/var/tmp` doesn't override the localStorage
  // value on remount; then reset the captured POST array so we can
  // assert only on traffic produced by the New-session click.
  await page.goto("/");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });
  await expandChrome(page);

  postedCwds.length = 0;
  await page.getByRole("button", { name: "New session" }).click();

  // Wait for the new session id (different from `firstId`).
  await expect(sessionCode).not.toHaveText(firstId, { timeout: 10_000 });
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });

  // Every post triggered by the New-session click used /tmp (the saved
  // cwd). StrictMode may double-post; we assert that NO post used a
  // different value, which catches a regression where the saved cwd
  // wasn't honored on remount.
  expect(postedCwds.length).toBeGreaterThanOrEqual(1);
  for (const cwd of postedCwds) expect(cwd).toBe("/tmp");

  // After the new session is bound, the active cwd reflects the saved
  // value and the pending hint is gone (the "saved but not applied"
  // state has been resolved).
  await expect(page.getByTestId("cwd-banner-current")).toHaveText("/tmp");
  await expect(page.getByTestId("cwd-banner-pending")).toHaveCount(0);
});
