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
