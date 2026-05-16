import { expect, test } from "@playwright/test";
import { cleanBackend, expandPending, isExpected409Noise } from "./_helpers";

// VIB-151 — soft mid-turn interrupt: multiple pending → FIFO drain.
//
// Buffers two distinct mid-turn messages while turn 1 is running. At the
// boundary, both drain in FIFO order into a single follow-up turn whose
// prompt is the concatenation of two `[USER MID-TURN] <ISO> <text>`
// entries joined by a blank line. The follow-up user bubble must contain
// BOTH texts in their submission order.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test("multiple mid-turn pending drain in FIFO order at boundary", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto("/");

  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });

  const sendBtn = page.getByTestId("composer-send");
  const textarea = page.getByRole("textbox");
  const pendingBanner = page.getByTestId("pending-banner");
  const pendingRows = page.getByTestId("pending-row");
  const userBubbles = page.locator(".bubble.bubble-user");

  // ── Turn 1 ──────────────────────────────────────────────────────────
  await textarea.fill("start turn 1");
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({
    timeout: 2_000,
  });

  // ── First pending entry ─────────────────────────────────────────────
  await textarea.fill("first pending");
  await sendBtn.click();
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "1", {
    timeout: 2_000,
  });

  // ── Second pending entry ────────────────────────────────────────────
  await textarea.fill("second pending");
  await sendBtn.click();
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "2", {
    timeout: 2_000,
  });

  // VIB-183 — banner is collapsed by default; expand to expose the row
  // list so the FIFO order assertions below can read each row.
  await expandPending(page);
  // Banner FIFO order: the first-typed message appears in the first row.
  await expect(pendingRows.nth(0)).toContainText("first pending");
  await expect(pendingRows.nth(1)).toContainText("second pending");

  // ── Boundary drain ──────────────────────────────────────────────────
  // Wait for the pending banner to empty (MidTurnDelivered) and the
  // drained user bubble (#2 — counting from 0, the original turn-1 user
  // bubble is index 0) to appear.
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "0", {
    timeout: 15_000,
  });
  await expect(userBubbles).toHaveCount(2, { timeout: 5_000 });

  // The drained bubble contains both entries in FIFO order, each prefixed
  // by `[USER MID-TURN] <ISO8601>`. The `indexOf` ordering check pins
  // the FIFO contract — "second pending" must appear AFTER "first
  // pending" in the bubble's text content. Two separate `[USER
  // MID-TURN]` occurrences prove the drain emitted both prefixes (not
  // a single concatenated line).
  const drained = userBubbles.nth(1);
  const drainedText = await drained.textContent();
  expect(drainedText).toContain("first pending");
  expect(drainedText).toContain("second pending");
  // Two `[USER MID-TURN]` markers — one per entry.
  const prefixMatches = drainedText?.match(/\[USER MID-TURN\]/g) ?? [];
  expect(prefixMatches.length).toBe(2);
  // FIFO order on the wire: "first pending" precedes "second pending"
  // in the rendered bubble.
  const firstIdx = drainedText?.indexOf("first pending") ?? -1;
  const secondIdx = drainedText?.indexOf("second pending") ?? -1;
  expect(firstIdx).toBeGreaterThanOrEqual(0);
  expect(secondIdx).toBeGreaterThan(firstIdx);

  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
