# D1 — Autonomous Testing Harness for the Implementing Agent

> Research date: 2026-05-10. Sources cited inline as `[N]` at the bottom.
> Parent: VIB-143 / VIB-147 (Group D). Related: **VIB-41** (Playwright + replay
> regression suite for VK chat — broader scope, deferred).

## Scope nuance — read this first

D1 is **NOT a shipped end-user feature**. It is the harness that **the implementing
agent** (Claude Code, Codex, etc.) runs **during agent-shell development** to
self-validate its own UI changes before declaring a task complete.

Loop:

```
agent edits component → bun run validate:ui → reads JSON output
                                            (ARIA tree, console, errors,
                                             network failures, screenshot path)
                          ↑                                                  ↓
                          └───────────────── iterate until clean ────────────┘
```

This is dev-loop infrastructure, not production code. It ships under
`experiments/agent-shell/scripts/`, never in any user-facing artifact.

## 1. Survey of what is already in the repo

| Asset | Status |
|---|---|
| `playwright.config.*` | **does not exist** (verified by glob) |
| `*.spec.{ts,tsx}` outside `node_modules` | **none** |
| Vitest tests | one (`diffDataAdapter.test.ts`) |
| Rust unit tests | ~20 `#[cfg(test)]` modules |
| Test fixtures | `packages/web-core/src/test/fixtures/normalized_entries.json` |
| QA mock executor | `crates/executors/src/executors/qa_mock.rs` |
| Playwright references | `AGENTS.md` and `.holicode/state/systemPatterns.md` mention "Playwright spec" as part of "verify after change" — aspirational, not wired |

The user's "częściowo chyba już działa" turns out to apply to the **VK
codebase's testing posture** (Vitest + Rust unit tests + fixtures), not to a
working Playwright/CDP harness. There is **no agent-self-validation loop in
this repo today**.

VIB-41 (existing tracker issue) confirms this same finding: "No Playwright
tests exist in the project." VIB-41 proposes a much broader Playwright +
session-replay + memory-profiling architecture for VK's chat regression suite.
**D1 is a strict subset of VIB-41's scope** — the agent-validation loop, with
no replay/regression intent — and lives in `experiments/agent-shell/`, not in
`packages/web-core/e2e/`.

## 2. The 2026 industry pattern (consensus)

ARIA accessibility tree snapshots (YAML) + console listener + screenshot-on-
demand, driven by Playwright headlessly. This is what Playwright MCP, browser-
use, Stagehand, OpenAI Operator, and Claude's computer-use all converge on.
Why ARIA over screenshots:

- Strips thousands of DOM nodes down to interactive surface (buttons, links,
  inputs, headings, landmarks) — six lines vs six thousand.
- Deterministic, no vision model needed.
- Stable `ref` IDs (`e5`, `e10`, …) survive across renders better than CSS
  selectors do.

Two relevant Playwright APIs [1][2]:

- `page.accessibility.snapshot()` — JSON tree `{role, name, value, children}`.
- `locator.ariaSnapshot()` — YAML string, the format Playwright recommends
  and what Playwright MCP exposes.

## 3. Reference projects

| Project | What it does | Relevance |
|---|---|---|
| **Microsoft Playwright MCP** [3] | 60+ tools (click/type/snapshot/screenshot/network) exposed as MCP | Interactive driving by an MCP-aware agent. Heavier than we need for v0.1 |
| **browser-use** [4] | Hybrid DOM + a11y + screenshot-when-ambiguous; 89 % on WebVoyager | Same pattern, Python-side |
| **Stagehand / AgentQL / OpenAI Operator** | ARIA-first | Same consensus |
| **`@axe-core/playwright`** | a11y assertions plugin | Smoke check; covers ~30–40 % of WCAG; defer to v0.2 |
| **Storybook test-runner** [5] | Playwright-powered, renders each story | Overkill at v0.1 (no story files yet); reconsider when component lib matures |
| **Cypress** | In-browser test runner | Skip — weaker headless/CI ergonomics, no first-class `accessibility.snapshot()` |
| **Cline** [6] | Documented browser-automation loop with screenshots + console + human approvals | Closest to "agent self-validates UI in OSS" today |
| **Claude Code / Cursor / Aider** | Rely on human, or on user-wired Playwright MCP | No built-in headless self-validation |

Implication: **no off-the-shelf "agent self-validates UI" turnkey product
exists.** A thin custom harness is the standard play.

## 4. Recommended minimum harness (v0.1)

The whole thing is ~50 lines of TypeScript. No test framework. No assertions.
Just structured observation; the agent decides what to do with the JSON.

`experiments/agent-shell/scripts/validate-ui.ts`:

```ts
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const url = process.env.URL ?? 'http://localhost:5173';
const screenshot = `out/agent-validate/${Date.now()}.png`;
await mkdir(dirname(screenshot), { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage();
const console_: string[] = [];
const errors: string[] = [];
const networkFailures: { url: string; status: number }[] = [];

page.on('console', m => console_.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => errors.push(String(e)));
page.on('response', r => {
  if (r.status() >= 400) networkFailures.push({ url: r.url(), status: r.status() });
});

await page.goto(url, { waitUntil: 'networkidle' });
const aria = await page.locator('body').ariaSnapshot();
await page.screenshot({ path: screenshot, fullPage: true });

console.log(JSON.stringify({ url, aria, console: console_, errors, networkFailures, screenshot }, null, 2));
await browser.close();
```

Wire-up in `experiments/agent-shell/package.json`:

```json
{
  "scripts": {
    "validate:ui": "bun run scripts/validate-ui.ts",
    "validate:ui:install": "playwright install chromium"
  },
  "devDependencies": {
    "playwright": "^1.49.0"
  }
}
```

Agent contract: "Run `bun run validate:ui` against `URL=…`, parse the JSON,
treat non-empty `errors[]` / `networkFailures[]` as a fail signal, look for
expected ARIA nodes, iterate." No test runner. Exit code 0 always — errors
are *data*, not failures, because the loop is iterative, not gating.

## 5. Why a vanilla script beats Playwright MCP at v0.1

Playwright MCP [3] exposes Playwright as MCP tools. Excellent for **interactive
multi-step driving**, where the agent adaptively clicks/types based on what it
sees. For agent-shell's **change-component → re-validate** loop, a one-shot
script returning a single JSON blob is faster, cheaper, and produces less
context noise.

| | Vanilla script | Playwright MCP |
|---|---|---|
| Setup | `bunx playwright install chromium` + 50 LoC | MCP server config |
| Best for | One-shot validation | Adaptive driving |
| Context cost | Single JSON dump | Per-tool round-trip |
| Composability | Pre-scripted scenarios | Agent picks next action |
| Complexity | Negligible | Non-trivial |

Adopt Playwright MCP later when scenarios become exploratory ("click through
chat, verify SSE events render correctly").

## 6. Cross-link to VIB-41

VIB-41 plans a Playwright + CDP + session-replay test corpus for VK's chat
pipeline (memory profiling, WS frame capture, regression snapshots). D1 lives
upstream of that work:

- D1 deliberately omits replay, virtualization profiling, regression corpora,
  and CI integration.
- D1 lives in `experiments/agent-shell/`. VIB-41 lives in `packages/web-core/e2e/`.
- The harness sketched here can be **forklifted** into VIB-41's substrate: same
  Playwright dependency, same `chromium.launch()` boot, same ARIA pattern.
  VIB-41 adds the CDP probes (`HeapProfiler`, `Performance.getMetrics`,
  `Network.webSocketFrameReceived`) and the session-replay route interception
  on top.

## 7. Risks and unknowns

- **Bun + Playwright** — Playwright is Node-targeted but works under Bun's
  Node-compat shim. Verify `bunx playwright install chromium` and a smoke run
  on the Coder workspace before treating this as wired.
- **Vite dev server boot timing** — `networkidle` is conservative but slow.
  For agent loops where determinism > speed, prefer `domcontentloaded` and
  add an explicit `waitForSelector` for a known sentinel (e.g. composer textarea).
- **ARIA snapshot drift** — `locator.ariaSnapshot()` output format is YAML and
  evolves with Playwright. **Pin** (exact version) Playwright in the
  experiment's `package.json` — e.g. `"playwright": "1.49.0"`, not `^1.49` —
  to keep agent-readable output stable across environments. Use `^1.49` only
  if you accept some drift in exchange for security patch flow.
- **Headless ≠ headful for some bugs** — visible scroll measurement / focus
  issues sometimes only repro with headed Chromium. Provide `HEADED=1` toggle
  in the script for human debugging.
- **Screenshots aren't free** — emit them but don't auto-feed them to the
  agent unless ARIA + console fail to disambiguate. Saves tokens.

## 8. Recommendation

**Recommended for agent-shell v0.1 PoC.**

The 50-LoC vanilla Playwright script is the lightest viable agent
self-validation loop and matches the consensus 2026 pattern (ARIA + console +
screenshot). No test framework, no Storybook, no MCP wiring. Cross-link VIB-41
in the script's header comment so future harvest into the broader VK
regression suite is obvious.

**Defer to v0.2+:**
- `@axe-core/playwright` smoke gate.
- Playwright MCP wiring (when scenarios become exploratory).
- Multi-page scenarios and SSE-aware waiters.
- Network mocking for offline runs.
- Trace / video artifacts.

**Skip:**
- Cypress.
- Storybook test-runner (until a component library exists in agent-shell).
- Custom CDP probes (those belong to VIB-41, not D1).

---

## Sources

[1] [Playwright ARIA snapshots](https://playwright.dev/docs/aria-snapshots)
[2] [Playwright Accessibility (axe-core)](https://playwright.dev/docs/accessibility-testing)
[3] [microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp)
[4] [browser-use/browser-use](https://github.com/browser-use/browser-use)
[5] [storybookjs/test-runner](https://github.com/storybookjs/test-runner)
[6] [cline/cline](https://github.com/cline/cline)
[7] [Vercel agent-browser: accessibility-first approach](https://zylos.ai/research/2026-01-14-vercel-agent-browser)
[8] **VIB-41** — *Build Playwright-based test harness for chat pipeline with live diagnostics* (Vibe Kanban tracker, internal — no public HTTP permalink; reference issue ID `ab240e76-b7b6-45d1-b1b9-d7b63eb54939`)
