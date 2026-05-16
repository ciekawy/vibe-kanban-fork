# agent-shell

Minimal TypeScript PoC that mirrors Vibe Kanban's core value (spawn an AI
coding CLI + render the conversation in a chat UI) with a fresh,
lightweight architecture. Closes the v0.1 epic
[`VIB-98`](https://github.com/ciekawy/vibe-kanban) — see
[`.holicode/specs/agent-shell/`](../../.holicode/specs/agent-shell/) for
the spec set (business → functional → technical design → tasks).

> **Status**: v0.1 (T1–T8 landed on `feature/agent-shell-poc`). Ready
> for the side-by-side walkthrough — see
> [`docs/side-by-side.md`](docs/side-by-side.md).

## Architectural principles

- KISS / DRY / PoC grade — designed independently from VK's 5-stage
  derivation pipeline.
- One Bun process serves both the HTTP API and the SSE channel; a single
  `claude` subprocess at a time.
- AG-UI events on the wire, assistant-ui's `ExternalStoreRuntime` on the
  client.
- Localhost-only, no auth, no worktrees in v0.1 (see TD-FOLLOWUPs in
  `.holicode/specs/agent-shell/02-technical-design.md` §10 for the
  deferred surface).

## Stack v0.1

| Layer | Choice |
|---|---|
| Backend | Bun + Hono (one process, port `5181`) |
| Frontend | React 19 + Vite + `@assistant-ui/react` (port `5180`) |
| Wire protocol | AG-UI events over SSE |
| CLI | `claude --output-format=stream-json --include-partial-messages` via `Bun.spawn` |
| Storage | In-memory session map + append-only JSONL log under `.sessions/` |
| Tests | `bun test` (unit) + Playwright (E2E with mocked stream-json fixture) |

## Prerequisites

| Tool | Version | Install |
|---|---|---|
| [Bun](https://bun.sh) | ≥ 1.1.0 | `curl -fsSL https://bun.sh/install \| bash` |
| Node.js | ≥ 20 (for Playwright tooling) | use your usual toolchain |
| `claude` CLI | ≥ 2.x | `npm i -g @anthropic-ai/claude-code` (or follow upstream) |
| Chromium (Playwright) | latest | `bunx playwright install chromium` (run once) |

The `claude` CLI must be authenticated for your account before
`agent-shell` can drive a real Claude Code session. Verify with
`claude --version`.

## Install

```bash
cd experiments/agent-shell
bun install
```

## Dev

```bash
bun run dev
```

Starts:

- **Backend** (Hono on Bun, `--hot`) at `http://localhost:5181`
- **Frontend** (Vite + React) at `http://localhost:5180`

Open <http://localhost:5180> — the page calls `GET /api/health`
(proxied through Vite to the backend) and renders the result inline.

#### Choosing a working directory

The runtime needs an absolute `cwd` to spawn `claude` against. It resolves
one in this order (first non-empty wins):

1. The `cwd` prop passed to `useAgentShellRuntime` (only relevant when
   embedding the hook in another app).
2. `?cwd=/absolute/path` query parameter on the page URL — bookmarkable
   and convenient for switching projects without a server restart.
3. `localStorage['agent-shell.cwd']` — populated automatically the first
   time you submit the in-banner cwd input below.
4. `VITE_AGENT_SHELL_CWD` from the dev server's environment — the
   default for CI / Playwright / `bun run dev` invocations.

If none of those is available, the page renders an inline banner with
an input field; type an absolute path, click **Use this cwd**, and the
session is created. The value is written to `localStorage` so subsequent
reloads pick it up automatically. A server-side rejection (e.g.
`cwd_not_found`) clears the persisted value and re-shows the banner with
the error.

### Useful scripts

| Command | Purpose |
|---|---|
| `bun run dev` | Run server (`--hot`) and Vite concurrently |
| `bun run check` | TS strict type-check (server + web) |
| `bun run lint` | ESLint flat config over `**/*.{ts,tsx}` |
| `bun run test` | Unit tests (`bun test test/*.test.ts`) |
| `bun run test:e2e` | Playwright E2E — mocked stream-json fixture, offline (auto-installs Chromium on first run) |
| `bun run test:e2e:real` | Playwright E2E — opt-in smoke against the real `claude` CLI (VIB-112; see "Smoke testing against real Claude" below) |
| `bun run build:web` | Production build of the frontend |
| `bun run report:loc` | Print TS+TSX SLOC per top-level dir (comparison metric, never fails) |

### Environment variables

| Var | Default | Purpose |
|---|---|---|
| `AGENT_SHELL_BACKEND_PORT` | `5181` | Hono listen port |
| `AGENT_SHELL_FRONTEND_PORT` | `5180` | Vite dev port |
| `AGENT_SHELL_HOST` | `localhost` | Bind address for Bun and Vite. Set to `0.0.0.0` for remote/proxied access (e.g. Coder workspace URL mapping); when this var is set, Vite also relaxes its Host-header validation (`allowedHosts: true`) so proxied hostnames work. When unset, Vite keeps its default Host validation (DNS-rebinding protection for local dev). |
| `AGENT_SHELL_SESSION_DIR` | `<repo>/.sessions` | JSONL log directory |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code binary |
| `CLAUDE_MODEL` | _(unset → CLI default)_ | Model id passed via `--model` |
| `CLAUDE_EFFORT` | _(unset → CLI default)_ | Reasoning-effort level passed via `--effort` (e.g. `low` / `medium` / `high` / `max`). Set `high` (or higher) to make `thinking` content blocks reliably stream — at default effort, modern Claude models often skip thinking on trivial prompts. |
| `AGENT_SHELL_MOCK_FIXTURE` | _(unset)_ | Fixture path for `spawnFromFixture` (T7 mock spawner). When set, the backend replays the JSONL fixture instead of spawning `claude`. |
| `AGENT_SHELL_MOCK_DELAY_MS` | `0` | Per-line replay delay for `spawnFromFixture`; positive values pace the fixture so cancel-mid-turn E2E variants have a real window. |
| `AGENT_SHELL_MAILBOX_PEER_QUOTA` | `3` | Per-peer (per `fromSessionId`) cap on outstanding `source: agent` mailbox entries before the substrate returns `EnqueueAck { status: 'rejected', reason: 'sender_quota_exceeded' }` (HTTP 429). See `server/mailbox.ts` + VIB-169. |
| `AGENT_SHELL_MAILBOX_TOTAL_CAP` | `50` | Total mailbox cap for non-user entries (the `user` lane is exempt). Once reached, additional `agent`/`scheduler`/`system` enqueues are rejected with `EnqueueAck { status: 'rejected', reason: 'mailbox_full' }` (HTTP 429). |
| `VITE_AGENT_SHELL_CWD` | _(unset)_ | Frontend default `cwd` used when no prop / `?cwd=` query / `localStorage` value is set. The page's in-banner input writes to `localStorage` when no source is configured. |
| `AGENT_SHELL_E2E_PORT_OFFSET` | `0` | Shifts every Playwright dev port by the same value (`5180/5181`, `5280/5281`, `5380/5381` → `+offset`). Recommended: set to `500` in any multi-worktree dev environment so a sibling worktree's `bun run dev` doesn't hijack Playwright's ports. Use values ≥ `500` — smaller offsets collide with Vite's HMR scratch ports on busy hosts. See `CLAUDE.md` § Multi-worktree port hijacking. |

## Test

```bash
# Unit tests (parser, reducer, agui emitter, sessions, sse):
bun run test

# Playwright E2E (one-time Chromium install bundled into pretest hook):
bun run test:e2e
```

The E2E suite runs against a mocked stream-json fixture, so it doesn't
require the real `claude` CLI. The mock spawner is gated by
`AGENT_SHELL_MOCK_FIXTURE` so an accidental run against the live CLI is
impossible.

### Smoke testing against real Claude

The default E2E suite stays offline so CI is deterministic. To prove the
stack actually round-trips a live `claude` invocation through the UI,
there's an opt-in smoke spec
([`test/e2e/real-claude-smoke.spec.ts`](test/e2e/real-claude-smoke.spec.ts),
VIB-112):

```bash
bun run test:e2e:real
# equivalent to:
# AGENT_SHELL_E2E_REAL_CLAUDE=1 playwright test --project=mock-real
```

Requirements:

- `claude` (or `$CLAUDE_BIN`) on PATH and authenticated. The spec
  self-skips with a clear reason if the binary is missing.
- Network access to Anthropic's API and a non-rate-limited account.

Outputs (gitignored under `experiments/agent-shell/`):

- `playwright-report/index.html` — HTML report with the trace and
  attached `session.jsonl` for the run. Open it after the smoke
  finishes to scrub through the UI state per step.
- `test-results/<test-folder>/trace.zip` — Playwright trace (also
  linked from the HTML report). Replay with
  `bunx playwright show-trace test-results/<test-folder>/trace.zip`.
- `.sessions/<session-id>.jsonl` — append-only AG-UI tape captured by
  the backend during the run. The spec attaches a copy to the report
  so you don't need to chase the on-disk path.

`AGENT_SHELL_E2E_REAL_CLAUDE=1` swaps the mocked webServers for a
real-Claude-capable backend on ports `:5380/:5381`; the offline fixture
suite and its servers do not start in this mode (see
`playwright.config.ts`).

### Fixture regeneration

To refresh a fixture against the real CLI:

```bash
claude --print --verbose \
  --output-format=stream-json \
  --include-partial-messages \
  --dangerously-skip-permissions \
  "<prompt>" > test/fixtures/<name>.jsonl
```

Sanitize before committing — strip session-specific paths, machine
identifiers, and any tool-result content that includes private data.

## Layout

```
experiments/agent-shell/
├── README.md
├── package.json              # Bun workspace
├── tsconfig.{base,server,web}.json
├── eslint.config.js
├── vite.config.ts
├── playwright.config.ts
├── server/                   # Hono on Bun (port 5181)
│   ├── main.ts               # Bun entry; starts Hono
│   ├── routes.ts             # HTTP + SSE routes
│   ├── sessions.ts           # in-memory session map (single-session v0.1)
│   ├── spawn.ts              # Bun.spawn wrapper + fixture mock
│   ├── parser.ts             # stream-json line parser
│   ├── agui.ts               # parser output → AG-UI events
│   ├── sse.ts                # Hono streamSSE bridge
│   ├── log.ts                # JSONL append-only log
│   └── env.ts                # env var typing + defaults
├── web/                      # React + Vite (port 5180)
│   ├── App.tsx, main.tsx, index.html, style.css
│   ├── runtime/
│   │   ├── useAgentShellRuntime.ts   # SSE consumer + ExternalStoreRuntime
│   │   ├── reducer.ts                # AG-UI events → ThreadMessage[]
│   │   └── types.ts                  # ordered-parts state model
│   └── components/
│       ├── MessageList.tsx, Composer.tsx
│       ├── ToolCard.tsx, ThinkingDetails.tsx
├── shared/
│   └── agui-types.ts         # AG-UI event types shared by server + web
├── scripts/
│   └── loc-measure.ts        # `bun run report:loc`
├── test/                     # bun test + Playwright
│   ├── *.test.ts             # unit tests
│   ├── e2e/                  # Playwright specs + helpers
│   └── fixtures/             # stream-json JSONL fixtures
└── docs/
    └── side-by-side.md       # VK ↔ agent-shell comparison runbook
```

`server/` and `web/` share only `shared/agui-types.ts` (pure TS types,
no runtime dependency). Vite builds `web/` only; Bun runs `server/`
directly (no bundle step in v0.1).

## Recovery contract

Two cleanup endpoints with intentionally different semantics:

- `POST /api/sessions/:id/cancel` — stops the **in-flight turn**. The
  emitter marks the turn `cancelled`; the session itself stays bound
  and can accept the next message immediately.
- `DELETE /api/sessions/:id` — releases the **session slot** entirely.
  Use this when the user wants a fresh session (the Composer's "new
  session" affordance does this), or when the session got stuck.

Cancel does NOT free the slot — that's deliberate, so a user can cancel
a long-running turn and immediately ask a follow-up without paying for
a fresh `claude` cold start.

## Writing E2E tests

A few non-obvious things, captured here so future contributors don't
relearn them:

1. **Pin selectors past the `__optimistic__…` placeholder**.
   `useExternalStoreRuntime` inserts a placeholder assistant message
   whenever `isRunning && lastMessage.role !== 'assistant'`. Cancel
   against that placeholder is a no-op. E2E specs key off
   `[data-message-role="assistant"]:not([data-message-id^="__optimistic"])`
   and wait for the streaming `.thinking` content (or a real text
   delta) before asserting.
2. **Always call `cleanBackend(request, baseURL)`** at the start of
   each spec. The backend is single-session in-memory; without an
   explicit `DELETE /api/sessions/:id`, the previous spec's session
   leaks into the next. Helper lives at `test/e2e/_helpers.ts`.
3. **Suppress `409` console noise from React.StrictMode** via
   `isExpected409Noise()` in the helpers. StrictMode double-invokes
   effects in dev, and the second `POST /api/sessions` deterministically
   gets a `409 already_active`. The helper filters that single noise
   pattern; real 409s still surface. (Tracked as **VIB-109**: an
   in-flight POST guard in `useAgentShellRuntime.ts` is the proposed
   v0.2 fix.)

## Side-by-side comparison

[`docs/side-by-side.md`](docs/side-by-side.md) is a fillable runbook
for running agent-shell next to Vibe Kanban on the same Claude Code
session, with an assessment grid plus a "value density" LOC comparison
row. It's the headline T8 deliverable; walk through it before
approving v0.1.

## Spec source-of-truth

- Epic + stories + technical design + per-task specs:
  [`.holicode/specs/agent-shell/`](../../.holicode/specs/agent-shell/)
- Research basis:
  [`docs/research/chat-rendering-layer-spike.md`](../../docs/research/chat-rendering-layer-spike.md),
  [`docs/research/area-d-session-chat.md`](../../docs/research/area-d-session-chat.md)

## Branch workflow

- Feature branch: `feature/agent-shell-poc`. Each implementation issue
  ran in its own VK workspace via
  `mcp__vibe_kanban__start_workspace_session`, with the branch named
  `vk/<id>-<slug>` and a PR back to `feature/agent-shell-poc`.
- `feature/agent-shell-poc` does NOT merge to `main` until v0.1 is
  reviewed and approved by the user (per VIB-98 acceptance).
