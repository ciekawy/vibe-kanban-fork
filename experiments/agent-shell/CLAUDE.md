# agent-shell — agent guidance

Scoped, durable gotchas for any agent working in `experiments/agent-shell/`.
This file is loaded automatically when an agent's working directory is inside
this folder, so keep it tight: only the recurring traps that have already
burned someone, with the unstick recipe.

For broader fork conventions see `vibe-kanban/CLAUDE.md` at the repo root.

## Multi-worktree port hijacking

**Symptom**: Playwright tests hang at `(creating…)` for ~10s, fail with
selector misses against unfamiliar markup, or pass against stale code that
contradicts what's in the working tree. The Playwright dev log shows it
"reused" an existing server on `:5180`/`:5181` (or `:5280`/`:5281`).

**Root cause**: this fork's agent-orchestrator workflow routinely runs
multiple Coder + Vibe Kanban worktrees on the same host. Any of them can
have a `bun run dev` running. Pre-VIB-120, `playwright.config.ts` set
`reuseExistingServer: !CI` for the mock webServers, so a sibling worktree's
dev server (which has none of the mock-fixture env vars) silently held the
port and Playwright reused it. Tests then ran against a real-Claude-capable
backend with no fixture — confusing and intermittent.

VIB-120 hard-set `reuseExistingServer: false` for the two mock webServers
(success + error). Playwright now always spawns its own. **But it still
fails at `webServer.command` startup if the port is held by an orphan from
another worktree.**

**Practical implication of always-spawn for mock mode**: even a *correctly*
mock-fixture-env'd `bun run dev` running on the default ports will collide
with Playwright's own spawn — Playwright now refuses to reuse, by design,
because the prior policy (`reuseExistingServer: !CI`) couldn't tell apart
"correct env" from "stale wrong env" and silently picked wrong-env
processes. The trade-off: you can no longer "warm up" your dev server and
have Playwright reuse it for mock tests; either let Playwright spawn its
own (default; ~1.5s cold-start per webServer is fine) or run on a
different port via `AGENT_SHELL_E2E_PORT_OFFSET=500` if you want both your
dev server and the test run alive at the same time. The real-Claude smoke
server (`:5380/:5381`) still reuses outside CI — its env shape is stable
so the footgun doesn't apply.

**Fast unstick** (kills only `bun --hot` processes — your own dev session
included; restart it after):

```bash
pkill -f 'bun --hot' && CI=1 bun run test:e2e
```

`CI=1` is belt-and-braces — it forces Playwright into its non-reuse CI
mode (`reuseExistingServer: false` everywhere, including the real-Claude
smoke server which would otherwise be reusable) and bumps `retries` to 1.
It does NOT change Bun-side behavior; the spawned `bun run dev` is still
`--hot`. The retry bump is what catches transient cold-start flakes when
two webServers come up in parallel.

**Persistent mitigation** for routine multi-worktree dev (the recommended
default for any Coder host with two or more agent worktrees):

```bash
AGENT_SHELL_E2E_PORT_OFFSET=500 bun run test:e2e
```

Shifts every Playwright dev port by the same offset
(`:5180→:5680`, `:5280→:5780`, `:5380→:5880`). **Use ≥ 500** — early
attempts with `10` were insufficient because Vite's HMR + scratch ports
land in the `:5190..:5230` range on a busy Coder host, so a +10 offset
still collides.

The env var is wired into `playwright.config.ts:25-34`. Defaults preserve
the canonical `5180/5181` ports so single-worktree dev is unaffected.

## `bun install` triggers a pnpm-only pre-push hook

**Symptom**: `git push` from a fresh checkout fails on a `pnpm: command not
found` error inside `.git/hooks/pre-push`, even though the experiment is
Bun-only.

**Root cause**: this repo uses `simple-git-hooks` (VIB-84), and its install
script runs as a postinstall hook of the **root** `package.json`. Running
`bun install` at `<repo-root>/` (or anywhere that traverses to the root
manifest) triggers the postinstall, which writes a `.git/hooks/pre-push`
that calls `pnpm run pre-push` — and pnpm is not installed by `bun install`.

**Two clean recipes**:

1. **Stay scoped**: `cd experiments/agent-shell/ && bun install`. This
   installs only the experiment's own deps, does NOT trigger the root
   postinstall, and keeps the existing pre-push hook intact (assuming pnpm
   was installed earlier on the host).
2. **Run pnpm once at workspace setup**: from `<repo-root>/`, run
   `pnpm install` first. Then a subsequent `bun install` inside
   `experiments/agent-shell/` is fine — pnpm is on PATH and the pre-push
   hook works.

If you've already burned the hook, re-run `pnpm install` from the repo root
to restore it (or temporarily push with `--no-verify`, but **only** as a
last resort and with the user's awareness).

## CSS: `box-sizing` flips need a fixed-`height` audit

**Symptom**: a CSS change that flips `box-sizing` globally (e.g.
`* { box-sizing: border-box }` on the root scope) makes scattered fixed
heights "feel right" until an E2E catches a 2-3px regression in a
streaming-thinking indicator clip or a similar size-sensitive element.

**Why** (lesson from VIB-121): every `height: <fixed-px>` declaration in
the same package was authored against the previously implicit
`content-box`. Switching to `border-box` shrinks each by the sum of the
element's padding and border. Visually subtle; Playwright catches it via
`expect(locator).toHaveCSS('height', '...')` or pixel-snapped clip
assertions.

**Rule**: any time you touch `box-sizing` at a scope wider than one
component, audit every `height: <number>` (and `min-height` / `max-height`)
declaration in that scope's package. Add a height-sensitive assertion to
the relevant E2E spec for any element where the visual fit matters
(thinking indicator, ToolCard header, MessageList row, etc.).

## Send button has multiple disable causes

The Composer's Send button is disabled when **any** of these is true:

- The textarea is empty / whitespace-only.
- `isRunning === true` (a turn is mid-flight; `useExternalStoreRuntime`
  flips this).
- The runtime hasn't initialized a session yet (no `cwd` resolved).

**Test gotcha**: after a cancel or error path, `isRunning` returns to
`false` but the textarea is still empty (the user's just-sent message was
already consumed). Asserting `await expect(send).toBeEnabled()` will fail
even though the surface is healthy. **Type fresh text into the textarea
first**, then assert. Pattern:

```ts
await composer.fill('hi'); // re-enables Send (non-empty + !isRunning)
await expect(send).toBeEnabled();
```

This came up multiple times across VIB-117 / VIB-121 / VIB-124 specs and
will keep coming up — the disable logic is correct; the test just has to
respect both axes.
