import { expect, test, type Page } from "@playwright/test";
import { cleanBackend, expandChrome, isExpected409Noise } from "./_helpers";

// VIB-121 — narrow-viewport smoke. Two scenarios at iPhone-SE size
// (375×667), one for the cwd-banner mode and one for an in-flight turn
// that lands an assistant bubble + a tool card with a `<pre>` code block.
// Both assert that the page itself does NOT scroll horizontally — the
// canonical regression we're guarding against (composer / banner /
// header / code-block all previously overflowed sub-1024px viewports).
//
// The cwd-banner case is triggered by navigating with a non-existent
// path: the backend returns 400 cwd_not_found, the runtime hook clears
// the resolved cwd, and the App's `cwdMissing` flips → CwdBanner renders.

test.use({ viewport: { width: 375, height: 667 } });

test.beforeEach(async ({ request, baseURL }) => {
  await cleanBackend(request, baseURL!);
});

// `documentElement.scrollWidth - clientWidth` is the canonical "is the
// page horizontally scrollable" check. Tolerate 1px of subpixel rounding
// across browser/dpr combos so the assertion isn't flaky on chromium.
async function expectNoHorizontalPageScroll(
  page: Page,
  label: string,
): Promise<void> {
  const overflowPx = await page.evaluate(() => {
    const el = document.documentElement;
    return el.scrollWidth - el.clientWidth;
  });
  expect(
    overflowPx,
    `${label}: page scrollWidth exceeds clientWidth by ${overflowPx}px`,
  ).toBeLessThanOrEqual(1);
}

test("mobile: viewport meta locks pinch-zoom (VIB-132)", async ({ page }) => {
  // The viewport meta is static markup so we can read it directly without
  // a session probe. We verify three of the four content directives:
  //   maximum-scale=1, user-scalable=no  (the lock — VIB-132)
  //   width=device-width                  (preserved baseline)
  // `initial-scale` is left implicit in the assertion (its presence
  // matters; its exact value is enforced by browsers anyway).
  await page.goto("/?cwd=/tmp");
  const content = await page
    .locator('meta[name="viewport"]')
    .getAttribute("content");
  expect(content, "meta[name=viewport] is missing").not.toBeNull();
  // Normalize whitespace so directive order doesn't fight regex anchors.
  const normalized = (content ?? "").replace(/\s+/g, " ").toLowerCase();
  expect(normalized).toMatch(/width=device-width/);
  expect(normalized).toMatch(/maximum-scale=1\b/);
  expect(normalized).toMatch(/user-scalable=no/);
});

test("mobile: shell uses dvh-aware height/min-height (VIB-132, VIB-175)", async ({
  page,
}) => {
  // Computed-px alone won't distinguish `100dvh` from `100vh` in headless
  // chromium without a virtual keyboard (both resolve to 667 at this
  // viewport), so an authored-rule check via CSSOM is the load-bearing
  // assertion: it inspects what's actually declared in the stylesheet.
  // CSSStyleDeclaration deduplicates properties on parse — only the last
  // valid value survives — so reading the property returns the dvh override
  // iff it's authored AND the parser accepts it. If a future change removed
  // the override (or a regressed browser dropped dvh), the value would fall
  // back to `100vh` and this test would fail.
  //
  // VIB-175: `.shell` switched from `min-height: 100dvh` to `height: 100dvh`
  // so the thread-viewport actually overflows + scrolls instead of letting
  // the body scroll. Body keeps `min-height: 100dvh` because there is no
  // upstream cap on the body — `min-height` is correct there.
  await page.goto("/?cwd=/tmp");
  const authored = await page.evaluate(() => {
    function lookup(selector: string, prop: string): string | null {
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList | undefined;
        try {
          rules = sheet.cssRules;
        } catch {
          // Cross-origin stylesheet — skip silently.
          continue;
        }
        if (!rules) continue;
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule && rule.selectorText === selector) {
            return rule.style.getPropertyValue(prop) || null;
          }
        }
      }
      return null;
    }
    return {
      shellHeight: lookup(".shell", "height"),
      bodyMinHeight: lookup("body", "min-height"),
    };
  });
  expect(authored.shellHeight, "authored .shell height").toBe("100dvh");
  expect(authored.bodyMinHeight, "authored body min-height").toBe("100dvh");

  // Supplemental smoke: with the override authored AND a 375x667 viewport,
  // the computed value should also resolve to ~viewport height. 1px
  // tolerance for sub-pixel rounding (matches the existing horizontal-
  // overflow assertion in this file).
  const computedPx = await page.evaluate(() => {
    const shell = document.querySelector(".shell");
    if (!shell) return -1;
    return parseFloat(window.getComputedStyle(shell).height);
  });
  expect(computedPx, "computed .shell height").toBeGreaterThanOrEqual(666);
  expect(computedPx, "computed .shell height").toBeLessThanOrEqual(668);
});

test("mobile: cwd banner + composer + header fit a 375px viewport", async ({
  page,
}) => {
  // Force the cwd-banner edit branch by failing the initial session-create
  // with a 400 cwd_not_found. The hook then clears resolvedCwd and the
  // banner derives `cwdMissing` true → edit mode; we verify the responsive
  // layout (banner row stacks, header wraps, no horizontal page scroll).
  //
  // VIB-183 — `cwdMissing` forces the chrome to expand even when the
  // user's stored preference is collapsed, so the banner is reachable
  // without calling expandChrome explicitly.
  await page.goto("/?cwd=/__vib121_no_such_path__");

  const banner = page.getByTestId("cwd-banner");
  await expect(banner).toBeVisible({ timeout: 10_000 });
  // VIB-131 — banner should be in edit mode here (no resolved cwd).
  await expect(banner).toHaveAttribute("data-mode", "edit");

  await expect(page.locator(".composer")).toBeVisible();
  await expect(page.locator(".shell-header")).toBeVisible();

  await expectNoHorizontalPageScroll(page, "cwd-banner edit mode");
});

test("mobile: compact-mode cwd banner is visible at 375px", async ({
  page,
}) => {
  // VIB-131 — the canonical regression. With the success-fixture's
  // `VITE_AGENT_SHELL_CWD=/tmp` resolved at mount, the banner must
  // render in compact mode (current cwd + Change button) and stay
  // visible at iPhone-SE width without forcing horizontal page scroll.
  //
  // VIB-183 — the banner now lives behind the collapsible chrome.
  // Open it before asserting visibility; the no-horizontal-scroll
  // budget still applies to the expanded layout.
  await page.goto("/");

  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });

  await expandChrome(page);

  const banner = page.getByTestId("cwd-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute("data-mode", "compact");
  await expect(page.getByTestId("cwd-banner-current")).toBeVisible();
  await expect(page.getByTestId("cwd-banner-change")).toBeVisible();

  await expectNoHorizontalPageScroll(page, "cwd-banner compact mode");
});

test("mobile: assistant bubble + tool-row code block stay within viewport", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !isExpected409Noise(m)) {
      consoleErrors.push(m.text());
    }
  });

  await page.goto("/?cwd=/tmp");
  const sessionCode = page.locator(".shell-session code");
  await expect(sessionCode).not.toHaveText("(creating…)", { timeout: 10_000 });

  const sendBtn = page.getByTestId("composer-send");
  await page.getByRole("textbox").fill("list files");
  await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
  await sendBtn.click();

  // Running shape — Stop is visible alongside Send, the thinking
  // indicator is up. This is when `.composer-row { flex-wrap: wrap; }`
  // is most likely to bite (Send + Stop + textarea contend for the
  // same row); the assertion guards both the running composer state
  // AND the indicator-row layout against horizontal page overflow.
  const stopBtn = page.getByRole("button", { name: "Stop" });
  await expect(stopBtn).toBeVisible({ timeout: 5_000 });
  await expectNoHorizontalPageScroll(page, "running mode");

  // Real assistant bubble (filter assistant-ui's `__optimistic__`
  // placeholder per the project-wide carry-forward selector).
  const assistantBubble = page
    .locator('.bubble.bubble-assistant:not([data-message-id^="__optimistic"])')
    .first();
  await expect(assistantBubble).toBeVisible({ timeout: 10_000 });

  // The tool row's expanded body embeds the `<pre>` code block we
  // explicitly bound (max-width: 100% + min-width: 0 on parents) so
  // long lines scroll inside the pre rather than push the page wider.
  // VIB-184 — `.tool-row` replaces the prior `.tool-card`.
  const toolRow = page.locator(".tool-row").first();
  await expect(toolRow).toBeVisible({ timeout: 10_000 });
  // Click the row trigger to expose the args/result preview blocks the
  // viewport assertion below cares about.
  await toolRow.locator(".tool-row-trigger").click();
  await expect(toolRow.locator(".tool-row-body")).toBeVisible();

  await expectNoHorizontalPageScroll(page, "post-turn mode");

  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
