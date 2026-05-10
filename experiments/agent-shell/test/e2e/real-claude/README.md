# real-Claude E2E suite

Gated by `AGENT_SHELL_E2E_REAL_CLAUDE=1`. Drives the real `claude` CLI
through user-visible flows that mocked fixtures cannot reproduce.

## Specs

| Spec | Covers | Regression for |
|------|--------|----------------|
| `multi-turn.spec.ts` | Two consecutive turns share a session without a "Session ID already in use" error; both render real assistant bubbles. | B2 (Claude session-id resume bug). Implicitly: B4 (indicator regression on 2nd turn). |
| `reload-restore.spec.ts` | After a turn completes, `page.reload()` preserves the URL `/sessions/<id>`, replays the prior assistant bubble, and a follow-up turn still works. | B3 (history replay on reload). |
| `cancel-mid-turn.spec.ts` | Pressing `Stop` before any assistant content arrives cancels the run end-to-end; the JSONL log records a `session_cancelled` line. | — (real-CLI cancel coverage gap). |
| `long-turn.spec.ts` | A reasoning-heavy prompt at `CLAUDE_EFFORT=high` (>15s thinking window) streams to completion without the Bun SSE channel dropping. | B1 (Bun SSE 10s idleTimeout). |

The existing `../real-claude-smoke.spec.ts` (single-file, two tests)
covers the basic round-trip and streaming-thinking visibility (VIB-114)
and runs alongside this suite under the same Playwright project.

## Running

A `claude` CLI on `PATH` (or `CLAUDE_BIN`) authenticated against the API
is required. Specs `test.skip` cleanly when the env var is unset or the
binary is missing.

```bash
# Default invocation — uses CLAUDE_EFFORT=high from playwright.config.ts.
bun run test:e2e:real

# Or, equivalently, with explicit env:
AGENT_SHELL_E2E_REAL_CLAUDE=1 bun playwright test --project=real-claude
```

The default `bun run test:e2e` (no env var) skips this directory.

## Artifacts

Every spec attaches the JSONL session log (`session.jsonl`) to the
Playwright HTML report so a reviewer can scrub the AG-UI tape post-mortem
without re-driving the demo. Look in `playwright-report/` after a run.

## Why these specs exist

The mocked Playwright suite (VIB-105 / VIB-112 / VIB-124) shipped a clean
green CI but missed four real bugs landed during VIB-126 testing — B1
through B4 above. The user feedback that closed VIB-126 was: "earlier
user reports and expected behavior can be tested with playwright first."
This suite is that test.

## Notes on flake budget

Real Claude responses are non-deterministic. Each spec asserts on
behavioural shape (a real assistant bubble exists; a JSONL kind line was
appended) rather than exact text content. The Krakow/Warsaw two-train
prompt is well-rehearsed across VIB-114 and reliably elicits the
thinking-heavy path needed for `long-turn` and `cancel-mid-turn`.

If a spec turns flaky over time, prefer tightening the JSONL-side
assertion (canonical, route-emitted) over the DOM-side one (subject to
streaming order and assistant-ui's optimistic placeholder timing).
