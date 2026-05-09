# agent-shell

Minimal TypeScript POC that mirrors Vibe Kanban's core value (spawn AI coding CLI + render conversation in chat UI) using a fresh, lightweight architecture.

**Status**: planning phase. See linked epic in Vibe Kanban project for current state.

## Architectural principles

- KISS / DRY / PoC grade
- Designed independently from VK (reference, don't copy the 5-stage derivation pipeline)
- Lightweight, scalable, modern
- Comparable to VK side-by-side on the same Claude Code session

## Stack v0.1

- **Backend**: Bun + Hono
- **Frontend**: React + Vite + `@assistant-ui/react`
- **Protocol**: AG-UI events over SSE
- **CLI**: Claude Code via `Bun.spawn()` with `--output-format=stream-json` (single CLI, single session in v0.1)

## v0.1 Constraints

- In-memory state + JSONL session log files (no SQLite)
- Localhost-only, no auth
- No worktrees — spawn CLI in CWD given by request
- `--dangerously-skip-permissions` mode (HITL via `useInterrupt` is v0.2)
- Single concurrent session

## Out of scope v0.1

- Multi-CLI adapters (Codex, Gemini, OpenCode) → v0.2
- Approval cards / HITL → v0.2
- Worktree management → v0.2
- Multi-session → v0.2
- Any change to VK itself

## Branch / workflow

- Feature branch: `feature/agent-shell-poc` (this)
- Each implementation issue → own VK workspace via `workspace-orchestrate`
- Each issue: task-implement → dev-review-loop → merge to `feature/agent-shell-poc`
- `feature/agent-shell-poc` does NOT merge to `main` until POC is reviewed and approved

## Sources of truth

- Spec: `.holicode/specs/` (epic + stories + technical-design once spec-workflow runs)
- Research basis: `docs/research/chat-rendering-layer-spike.md`, `docs/research/area-d-session-chat.md`

## Getting Started (T1 scaffold)

Prerequisites: [Bun](https://bun.sh) ≥ 1.1.0 (`curl -fsSL https://bun.sh/install | bash`).

```bash
cd experiments/agent-shell
bun install
bun run dev
```

This starts:

- **Backend** (Hono on Bun) at `http://localhost:5181`
- **Frontend** (Vite + React) at `http://localhost:5180`

Open <http://localhost:5180> — the page calls `GET /api/health` (proxied
through Vite to the backend) and renders the result inline.

### Useful scripts

| Command | Purpose |
|---|---|
| `bun run dev` | Run server (`--hot`) and Vite concurrently |
| `bun run check` | TS strict type-check (server + web) |
| `bun run lint` | ESLint (flat config) over `**/*.{ts,tsx}` |
| `bun run build:web` | Production build of the frontend |

### Environment overrides

| Var | Default |
|---|---|
| `AGENT_SHELL_BACKEND_PORT` | `5181` |
| `AGENT_SHELL_FRONTEND_PORT` | `5180` |

### Layout

```
experiments/agent-shell/
├── server/         # Hono on Bun (port 5181)
├── web/            # React + Vite (port 5180)
├── shared/         # Cross-cutting types (AG-UI placeholder; T3 fills it)
├── package.json    # Bun workspace
├── tsconfig.{base,server,web}.json
├── eslint.config.js
├── vite.config.ts
└── README.md
```

Note on ESLint config: ESLint 10 (Feb 2026) removed legacy `.eslintrc.*`,
so this scaffold uses the flat-config equivalent (`eslint.config.js`)
rather than the `.eslintrc.cjs` named in the original T1 spec. The
acceptance criterion (`bun run lint` passes) is unchanged.
