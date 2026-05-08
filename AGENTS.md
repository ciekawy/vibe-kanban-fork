# Repository Guidelines

## Project Structure & Module Organization
- `crates/`: Rust workspace crates — `server` (API + bins), `db` (SQLx models/migrations), `executors`, `services`, `utils`, `git` (Git operations), `api-types` (shared API types for local + remote), `review` (PR review tool), `deployment`, `local-deployment`, `remote`.
- `packages/local-web/`: Local React + TypeScript app entrypoint (Vite, Tailwind). Shell source in `packages/local-web/src`.
- `packages/remote-web/`: Remote deployment frontend entrypoint.
- `packages/web-core/`: Shared React + TypeScript frontend library used by local + remote web (`packages/web-core/src`).
- `shared/`: Generated TypeScript types (`shared/types.ts`, `shared/remote-types.ts`) and agent tool schemas (`shared/schemas/`). Do not edit generated files directly.
- `assets/`, `dev_assets_seed/`, `dev_assets/`: Packaged and local dev assets.
- `npx-cli/`: Files published to the npm CLI package.
- `scripts/`: Dev helpers (ports, DB preparation).
- `docs/`: Documentation files.

### Crate-specific guides
- [`crates/remote/AGENTS.md`](crates/remote/AGENTS.md) — Remote server architecture, ElectricSQL integration, mutation patterns, environment variables.
- [`docs/AGENTS.md`](docs/AGENTS.md) — Mintlify documentation writing guidelines and component reference.
- [`packages/local-web/AGENTS.md`](packages/local-web/AGENTS.md) — Web app design system styling guidelines.

## Managing Shared Types Between Rust and TypeScript

ts-rs allows you to derive TypeScript types from Rust structs/enums. By annotating your Rust types with #[derive(TS)] and related macros, ts-rs will generate .ts declaration files for those types.
When making changes to the types, you can regenerate them using `pnpm run generate-types`
Do not manually edit shared/types.ts, instead edit crates/server/src/bin/generate_types.rs

For remote/cloud types, regenerate using `pnpm run remote:generate-types`
Do not manually edit shared/remote-types.ts, instead edit crates/remote/src/bin/remote-generate-types.rs (see crates/remote/AGENTS.md for details).

## Build, Test, and Development Commands
- Install: `pnpm i`
- Run dev (web app + backend with ports auto-assigned): `pnpm run dev`
- Backend (watch): `pnpm run backend:dev:watch`
- Web app (dev): `pnpm run local-web:dev`
- Type checks: `pnpm run check` (frontend + all backend Rust workspaces) and `pnpm run backend:check` (all backend Rust workspaces, including `crates/remote`)
- Rust tests: `cargo test -p <crate-name>` (targeted; see Testing Guidelines)
- Generate TS types from Rust: `pnpm run generate-types` (or `generate-types:check` in CI)
- Prepare SQLx (offline): `pnpm run prepare-db`
- Prepare SQLx (remote package, postgres): `pnpm run remote:prepare-db`
- Local NPX build: `pnpm run build:npx` then `pnpm pack` in `npx-cli/`
- Format code: `pnpm run format` (runs `cargo fmt` for all backend Rust workspaces + web-core/web Prettier)
- Lint: `pnpm run lint` (runs web/ui ESLint + `cargo clippy` for all backend Rust workspaces)

## Before Completing a Task
- Run `pnpm run format` to format all Rust workspaces and web code.

## Coding Style & Naming Conventions
- Rust: `rustfmt` enforced (`rustfmt.toml`); group imports by crate; snake_case modules, PascalCase types.
- TypeScript/React: ESLint + Prettier (2 spaces, single quotes, 80 cols). PascalCase components, camelCase vars/functions, kebab-case file names where practical.
- Keep functions small, add `Debug`/`Serialize`/`Deserialize` where useful.

## Testing Guidelines
- Rust: prefer unit tests alongside code (`#[cfg(test)]`). Run only the crate(s) you changed — e.g., `cargo test -p executors` — **not** `cargo test --workspace`. The full workspace test suite takes 15–30 min and uses ~20 GB of disk; avoid it unless explicitly asked.
- Web app: ensure `pnpm run check` and `pnpm run lint` pass. If adding runtime logic, include lightweight tests (e.g., Vitest) in the same directory.
- If Rust build artifacts are causing disk pressure, run `cargo clean` after large test/build sessions to recover space. (Don't do this routinely after every targeted run — it discards the incremental cache and forces a full rebuild next time.)

## Security & Config Tips
- Use `.env` for local overrides; never commit secrets. Key envs: `FRONTEND_PORT`, `BACKEND_PORT`, `HOST` 
- Dev ports and assets are managed by `scripts/setup-dev-environment.js`.

## HoliCode Workflow & Agent Dispatch (must read for any agent in this repo)

This fork uses the HoliCode framework (`.holicode/`) for spec-driven, multi-session work. **Every agent operating in this repo must follow these dispatch principles** — they are not enforced by the skills; they are enforced by you.

### Core principle: tracked issues run in dedicated VK workspaces, not as Task subagents

A "tracked issue" is anything created in the Vibe Kanban issue tracker (epic, story, task, sub-issue) that represents work whose progress should be visible across sessions and reviewable as a unit.

- **Use `mcp__vibe_kanban__start_workspace_session`** to dispatch tracked issues. This spawns a fresh autonomous Claude/Codex/etc. session in its own worktree, with its own context, that reports back via `agent-session-protocol`. This is the canonical HoliCode pattern.
- **Do NOT use the `Agent` tool with `subagent_type=spec-workflow` / `task-implement` / `orchestrate-story` etc. for tracked issue execution.** Task subagents inherit the parent's context, pollute it, and break the per-issue workspace audit trail.
- Task subagents (`Agent` tool) ARE appropriate for: parallel research/recon dispatches, intra-issue sub-tasks that shouldn't pollute the parent's context (e.g., a long file scan whose summary is enough), quick verifications.
- Decision rule: "is this work a HoliCode-tracked issue?" → yes → `start_workspace_session`. No → Task subagent or direct execution.

### Verify simple_id immediately after issue creation

`mcp__vibe_kanban__create_issue` returns a UUID. The human-readable identifier (`simple_id` like `VIB-98`) is assigned by the backend. **Always follow `create_issue` with `mcp__vibe_kanban__get_issue` (or use the `simple_id` returned) and reference the issue by its `simple_id` in commit messages, branch names, and inter-session comms.** Do not assume sequential numbering — verify.

### Skills baseline (in `.claude/skills/`)

- `agent-session-protocol` — A2A YAML front-matter protocol for parent ↔ child session comms. Use whenever a child session must report completion / ask / escalate problems.
- `dev-review-loop` — peer-review loop after implementation, before PR. A second session reviews; the implementing session validates findings; loop until sign-off.
- `workspace-orchestrate` — wraps `start_workspace_session` with branching/PR conventions.
- `task-implement` — picks up a planned task spec and implements it.
- `agentic-env-lifecycle` — push → PR → merge handoff after sign-off.

### Runtime autonomy responsibilities (skills don't enforce these — you must)

- **No preassumptions**: verify before acting. If a command, file path, dependency, or API behavior is uncertain, run a check (`grep`, `ls`, `--help`, `WebSearch`) before committing to a plan.
- **Proactive sync**: surface progress, blockers, and surprises to the parent session without being asked. Don't batch up bad news.
- **Proactive conflict resolution**: when working in a worktree where another agent may be active, watch for branch divergence, file conflicts, and stale state. Resolve early, escalate to parent if scope of conflict exceeds local fix.
- **Web research when stuck**: use `WebSearch` and `WebFetch` rather than guessing.
- **Bias to verification**: at the end of any non-trivial change, run the project's checks (`pnpm run check`, `pnpm run lint`, targeted `cargo test -p <crate>`, Playwright spec, etc.) and only mark complete after green output.

Detail and rationale: `.holicode/state/systemPatterns.md` § HoliCode Dispatch Protocol.

