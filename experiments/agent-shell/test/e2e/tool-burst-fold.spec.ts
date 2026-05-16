// VIB-138 + VIB-184 — two-level tool-call fold E2E with compact rows.
//
// Drives the burst-fixture webServer (turn-with-tool-burst.jsonl) which
// produces one text part followed by FIVE consecutive tool_use blocks
// (Read, Read, Bash, Edit, Write). Asserts:
//   • exactly ONE outer ToolSequenceFold renders for the whole burst,
//   • the summary shows "5 tool calls" + the comma-joined names,
//   • inner rows are nested under the fold and default collapsed once
//     the run terminates (VIB-184 — rows are always the visual; the
//     "collapsed" state hides only the args/result body),
//   • clicking the outer summary toggles the body open/closed,
//   • clicking an inner row's trigger expands the body with args+result,
//   • inner rows use the compact `.tool-row` layout (no heavy card).

import { expect, test } from "@playwright/test";
import { cleanBackend, isExpected409Noise } from "./_helpers";

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test("two-level fold: burst of 5 tools renders one outer fold + nested compact rows", async ({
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

  const sendBtn = page.getByRole("button", { name: "Send" });
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  const textarea = page.getByRole("textbox");
  await textarea.fill("do many things");
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Wait until the assistant bubble has appeared.
  const assistantBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(assistantBubble).toBeVisible({ timeout: 5_000 });

  // Outer fold renders. The summary shows "5 tool calls".
  const fold = page.locator('[data-testid="tool-sequence-fold"]').first();
  await expect(fold).toBeVisible({ timeout: 5_000 });
  await expect(fold.locator(".tool-sequence-count")).toHaveText("5 tool calls");
  await expect(fold.locator(".tool-sequence-names")).toContainText("Read");
  await expect(fold.locator(".tool-sequence-names")).toContainText("Write");

  // Wait for the run to finish so the running→done transition fires and
  // VIB-164's auto-collapse rule applies. Send becomes visible again.
  await expect(sendBtn).toBeVisible({ timeout: 10_000 });

  // After auto-collapse the inner rows are hidden from layout.
  await expect(fold).not.toHaveAttribute("data-open", "true");
  await expect(fold.locator(".tool-sequence-body")).toHaveCount(0);

  // Click the summary to re-expand.
  await fold.locator(".tool-sequence-summary").click();
  await expect(fold).toHaveAttribute("data-open", "true");
  const body = fold.locator(".tool-sequence-body");
  await expect(body).toBeVisible();
  // Five nested compact rows inside the body.
  const innerRows = body.locator(".tool-row");
  await expect(innerRows).toHaveCount(5);
  // First inner row's name is "Read" (per fixture). Compact rows are
  // always visually present — "open" means the args+result body is
  // exposed; by default it isn't.
  const firstRow = innerRows.first();
  await expect(firstRow.locator(".tool-name")).toHaveText("Read");
  await expect(firstRow).not.toHaveAttribute("data-open", "true");
  await expect(firstRow.locator(".tool-row-body")).toHaveCount(0);
  // Nested rows carry the marker so the CSS can drop their own
  // left rule (the outer fold already shows one).
  await expect(firstRow).toHaveAttribute("data-nested", "true");

  // Drill into the first inner row.
  await firstRow.locator(".tool-row-trigger").click();
  await expect(firstRow).toHaveAttribute("data-open", "true");
  await expect(firstRow.locator(".tool-row-body")).toBeVisible();
  // Args preview contains the fixture path.
  await expect(firstRow.locator(".tool-row-body")).toContainText("a.ts");

  // No console errors throughout.
  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
