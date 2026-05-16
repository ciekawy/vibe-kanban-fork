import { expect, test } from "@playwright/test";
import { cleanBackend, expandPending, isExpected409Noise } from "./_helpers";

// VIB-151 — soft mid-turn interrupt: pending → deliver path (C3 §3 Model B).
//
// Drives the success-fixture webServer (turn-with-tool.jsonl, 200ms paced
// ≈ 3.4s per turn) — comfortable window to:
//   1. start turn 1 (Send → Stop appears, indicator visible)
//   2. type a mid-turn message and click Send while still in turn 1
//   3. observe the pending banner appear (MidTurnPending event)
//   4. wait for turn 1's natural completion (RunFinished{success})
//   5. observe the drain — pending banner disappears (MidTurnDelivered),
//      a SECOND user bubble appears containing the `[USER MID-TURN] <ISO>`
//      prefix, turn 2 begins (Stop visible again)
//
// The fixture is replayed verbatim regardless of prompt content, so turn 2's
// assistant content is identical to turn 1 (and the reducer's idempotent
// TextMessageStart appends to the same bubble — see CLAUDE.md's VIB-130
// note). Pinning the assertion to the USER bubble count keeps the contract
// independent of that quirk.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test("mid-turn pending → delivered at next turn boundary with [USER MID-TURN] prefix", async ({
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
  const userBubbles = page.locator(".bubble.bubble-user");

  // Empty initial state.
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "0");
  await expect(userBubbles).toHaveCount(0);

  // ── Turn 1 — initial submit ─────────────────────────────────────────
  await textarea.fill("start turn 1");
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Stop appears + Send flips to pending mode (running-state probe).
  const stopBtn = page.getByRole("button", { name: "Stop" });
  await expect(stopBtn).toBeVisible({ timeout: 2_000 });
  await expect(sendBtn).toHaveAttribute("data-mode", "pending", {
    timeout: 1_500,
  });
  await expect(userBubbles).toHaveCount(1);

  // ── Mid-turn — type a pending message while running ─────────────────
  // Send must remain enabled (VIB-151 contract). Submitting routes to
  // POST /pending and the banner appears once MidTurnPending lands.
  await textarea.fill("focus on B instead");
  await expect(sendBtn).toBeEnabled();
  await sendBtn.click();

  await expect(pendingBanner).toHaveAttribute("data-pending-count", "1", {
    timeout: 2_000,
  });
  // VIB-183 — banner is collapsed by default; expand to expose the row
  // list so the per-row text + Cancel button become reachable.
  await expandPending(page);
  const pendingRow = page.getByTestId("pending-row").first();
  await expect(pendingRow).toContainText("focus on B instead");

  // Textarea cleared on submit (same shape as the idle path).
  await expect(textarea).toHaveValue("");

  // ── Boundary — wait for turn 1 to end, drain to fire ───────────────
  // Turn 1 ends → MidTurnDelivered (banner clears) → RunStarted for
  // turn 2 → user TextMessage triple for the drained prompt. The
  // pending banner returning to 0-count is the drain assertion; the
  // SECOND user bubble (containing the [USER MID-TURN] prefix) is the
  // prompt-injection assertion.
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "0", {
    timeout: 15_000,
  });

  await expect(userBubbles).toHaveCount(2, { timeout: 5_000 });
  const drainedBubble = userBubbles.nth(1);
  await expect(drainedBubble).toContainText("[USER MID-TURN]");
  await expect(drainedBubble).toContainText("focus on B instead");

  // The drained turn (= turn 2) opens — Stop is visible again briefly
  // until the fixture replays end. We don't pin to its full completion
  // here; the drain assertion above is what locks VIB-151.

  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
