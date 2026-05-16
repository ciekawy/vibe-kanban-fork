# D1 — Follow-up: existing Playwright infrastructure correction

**Date:** 2026-05-12
**Reason:** correction to D1's "zero Playwright infra" claim, surfaced when planning VIB-148 implementation wave 1.

## The original D1 claim

D1-autonomous-testing-harness.md (round 1, sign-off in round 2) stated:

> Repo has zero Playwright/e2e infrastructure (verified — `playwright.config.*` does not exist; only Vitest test is `diffDataAdapter.test.ts`).

## What's actually there (verified 2026-05-12)

The original D1 verification was scoped to the **repo root**, not to **`experiments/agent-shell/`**. The agent-shell scope already ships a working Playwright setup:

```
experiments/agent-shell/
├── playwright.config.ts                  # 196 lines; multi-project, real-Claude gated by env var
└── test/e2e/
    ├── _helpers.ts                       # shared utilities for all specs
    ├── activity-indicator.spec.ts
    ├── activity-indicator-error.spec.ts
    ├── basic-turn.spec.ts
    ├── cancel.spec.ts
    ├── cwd-banner.spec.ts
    ├── cwd-resolution.spec.ts
    ├── mobile-responsive.spec.ts
    ├── real-claude-smoke.spec.ts
    ├── recovery.spec.ts
    ├── session-history-restore.spec.ts
    ├── session-history-ui.spec.ts
    ├── session-restore.spec.ts
    └── real-claude/                      # opt-in gated suite (`AGENT_SHELL_E2E_REAL_CLAUDE=1`)
        ├── _real-helpers.ts
        ├── README.md
        ├── cancel-mid-turn.spec.ts
        ├── long-turn.spec.ts
        ├── multi-turn.spec.ts
        └── reload-restore.spec.ts
```

That's **13 spec files + 1 opt-in gated suite of 4 more specs**, with shared helpers and a real-Claude smoke path. The infrastructure D1 recommended building "in ~50 LoC" is already there at a much larger scale, with multi-project config, HTML reporting, and a curated gating mechanism for expensive real-CLI tests.

## What this changes about D1's recommendation

D1's high-level direction is still right — agent self-validation during dev is the goal — but the work is **extend, not build from scratch**. Specifically:

### KEEP from D1's recommendation

- The **JSON-blob output shape** for agent consumption: `{ariaYaml, console, errors, networkFailures, screenshotPath}` — this is still the right contract for the agent to interpret e2e outcomes.
- The **ARIA YAML dump pattern** via `page.accessibility.snapshot()` — Playwright's built-in. Not currently used in agent-shell specs; worth adding as a helper.
- The **screenshot-on-failure** discipline — Playwright captures these by default in the existing config; just ensure they're surfaced in the agent-readable blob.
- **Defer**: Playwright MCP, Storybook test-runner, `axe-core` — same as D1 originally said.

### REVISE — concrete tasks for D1 as an implementable workstream

If/when an "agent self-validation harness" issue is opened (likely a sibling to VIB-148), the work is:

1. **Add an agent-facing helper** to `test/e2e/_helpers.ts` (or a new `test/e2e/_agent-blob.ts`) that any spec can call to emit the JSON blob: `await collectAgentBlob(page, { reason, ariaSnapshot: true, screenshot: true })`. Pure addition; no refactor of existing specs.
2. **Standardize the screenshot output path** so the agent knows where to look without parsing reporter output. Existing `playwright-report/` is HTML-reporter scoped; add a `test-results/agent-blobs/<spec>-<timestamp>.json` convention.
3. **Document the agent loop pattern** in `experiments/agent-shell/CLAUDE.md`: "after a UI change, run `pnpm exec playwright test <path>` → read the latest `agent-blob.json` → iterate". This is the doc-level glue D1 was getting at.
4. **Optional small spec**: a single `agent-loop-sanity.spec.ts` that exercises the harness path end-to-end, so the agent can verify its own tooling without running a full real-Claude turn.

Steps 1–3 are XS each (likely 1–2 hours total). Step 4 is S.

## Cross-link

- D1 original: [`D1-autonomous-testing-harness.md`](./D1-autonomous-testing-harness.md)
- D1 INDEX: [`INDEX.md`](./INDEX.md)
- VIB-41 — Playwright + replay regression for VK chat pipeline (upstream of agent-shell's harness; out-of-scope for agent-shell concerns)
- VIB-148 — implementation wave 1 epic where this follow-up was surfaced

## Verdict

D1 sign-off remains valid for the **direction and shape** of agent self-validation. But the **effort estimate** in the original D1 should be revised from "build a 50-LoC harness from scratch" to "**extend the existing 13-spec Playwright setup with an agent-blob helper, a standardized output path, and a small doc update**". This is good news — the foundation is already there, the agent just needs the right hook to read it.
