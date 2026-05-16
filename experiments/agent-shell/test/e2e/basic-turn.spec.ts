import { expect, test } from "@playwright/test";
import { cleanBackend, isExpected409Noise } from "./_helpers";

// STORY-02 Scenarios 1, 2, 4 (text + tool + result).
// Drives the success-fixture webServer (turn-with-tool.jsonl, 50ms paced).
// Asserts: user bubble appears < 1s, assistant bubble grows, tool card with
// `Bash` renders, run completes (Stop → Send) within 5s, no console errors.

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

test("basic turn: text + thinking + tool + completion", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto("/");

  // Wait for the runtime to establish a session (header flips off
  // "(creating…)") before driving any input — the Send button is gated
  // on `sessionReady` AND non-empty text, so checking `toBeEnabled`
  // before typing would race forever.
  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });

  const sendBtn = page.getByRole("button", { name: "Send" });
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  const textarea = page.getByRole("textbox");
  await textarea.fill("list files in /tmp");
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // User bubble within 1s.
  const userBubble = page.locator(".bubble.bubble-user").first();
  await expect(userBubble).toBeVisible({ timeout: 1_000 });
  await expect(userBubble).toContainText("list files in /tmp");

  // Stop button replaces Send while the run is in flight.
  const stopBtn = page.getByRole("button", { name: "Stop" });
  await expect(stopBtn).toBeVisible({ timeout: 2_000 });

  // Assistant bubble appears and grows. We pin to the *real* bubble
  // (not assistant-ui's `__optimistic__` placeholder) so streaming-content
  // assertions are unambiguous.
  const assistantBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(assistantBubble).toBeVisible({ timeout: 5_000 });
  await expect(assistantBubble).toContainText("list the files", {
    timeout: 5_000,
  });

  // Tool row renders with the Bash tool name (VIB-184 — compact row
  // replaces the prior heavy card; selector + behaviour update follow
  // the same trajectory as ToolSequenceFold).
  const toolRow = page.locator(".tool-row").first();
  await expect(toolRow).toBeVisible({ timeout: 5_000 });
  await expect(toolRow.locator(".tool-name")).toContainText("Bash");
  // Final state of the tool pill should be "done" — the fixture supplies
  // a tool_result (which sets ToolCardData.result) and a success result line.
  await expect(toolRow.locator(".tool-pill")).toHaveText("done", {
    timeout: 5_000,
  });

  // Stop becomes Send within 5s.
  await expect(sendBtn).toBeVisible({ timeout: 5_000 });
  await expect(stopBtn).toBeHidden();

  // No incomplete/cancelled annotation on the bubble.
  await expect(assistantBubble.locator(".bubble-meta")).toHaveCount(0);
  await expect(assistantBubble.locator(".bubble-error")).toHaveCount(0);

  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
