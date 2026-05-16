import { expect, test } from "@playwright/test";
import { cleanBackend, expandPending, isExpected409Noise } from "./_helpers";

// VIB-151 — soft mid-turn interrupt: pending → cancel path.
//
// Asserts that a pending entry removed from the banner BEFORE the turn
// boundary fires does NOT get delivered: when turn 1 ends, no MidTurnDelivered
// arrives, the pending banner stays empty, and no second user bubble is
// created. Pairs with the deliver spec (which proves the queue drains
// when not cancelled).

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test("mid-turn pending → cancelled before boundary, no delivery, no extra turn", async ({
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

  // ── Turn 1 ───────────────────────────────────────────────────────────
  await textarea.fill("start turn 1");
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  const stopBtn = page.getByRole("button", { name: "Stop" });
  await expect(stopBtn).toBeVisible({ timeout: 2_000 });

  // ── Pending typed mid-turn ──────────────────────────────────────────
  await textarea.fill("actually never mind");
  await sendBtn.click();
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "1", {
    timeout: 2_000,
  });
  // VIB-183 — banner is collapsed by default; expand so the row's text
  // + Cancel button become reachable.
  await expandPending(page);
  const pendingRow = page.getByTestId("pending-row").first();
  await expect(pendingRow).toContainText("actually never mind");

  // ── Cancel ──────────────────────────────────────────────────────────
  // Click the row's Cancel button → DELETE /pending/:id → MidTurnCanceled
  // event removes the row. Server is authoritative; we wait for the
  // count attribute, not for the click to resolve.
  await page.getByTestId("pending-cancel").first().click();
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "0", {
    timeout: 2_000,
  });

  // ── Wait for turn 1 to fully complete ───────────────────────────────
  // Stop must hide (RunFinished{success} from the fixture). Once it
  // hides, the turn loop wrapper checks pending → finds empty → breaks.
  // No second turn should start.
  await expect(stopBtn).toBeHidden({ timeout: 15_000 });

  // ── Drain assertion: NO second user bubble exists ──────────────────
  // With the pending entry cancelled before the boundary, the wrapper
  // sees an empty queue at turn end and does not open a follow-up turn.
  // The user bubble count stays at 1.
  //
  // We give the runtime a small settle window before re-asserting (the
  // wrapper's drain decision is synchronous on turn end, but the SSE
  // event delivery is async via the channel). 1s is generous given the
  // 200ms fixture pacing budget.
  await page.waitForTimeout(1_000);
  await expect(userBubbles).toHaveCount(1);
  await expect(pendingBanner).toHaveAttribute("data-pending-count", "0");

  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
