# agent-shell POC — Implementation Plan

| Field | Value |
|---|---|
| Epic | VIB-98 |
| Phase | 4 — Implementation Planning |
| Depends on | `02-technical-design.md` |

## Task Sequencing

```
T1 (workspace setup)
   │
   ├──► T2 (backend: spawn + stream-json parser)
   │       │
   │       └──► T3 (backend: AG-UI emitter + SSE routes)
   │               │
   │               └──► T4 (frontend: useAgentShellRuntime hook)
   │                       │
   │                       ├──► T5 (frontend: message rendering)
   │                       │
   │                       └──► T6 (frontend: composer wiring)
   │                               │
   │                               ▼
   │                            T7 (E2E Playwright with fixture)
   │                                    │
   │                                    ▼
   │                                T8 (docs + side-by-side runbook)
   │
   (T1 also unblocks T7 fixture-checking-in early; not on critical path)
```

Critical path: T1 → T2 → T3 → T4 → (T5 || T6) → T7 → T8.

T5 and T6 can run in parallel after T4 lands.

## Sub-issue Tracking Table

The Phase 5 step in the orchestration prompt creates a Vibe Kanban sub-issue
under VIB-98 for each task. Once created, this table is filled in with the
real `simple_id`s (e.g., `VIB-99`).

| Task | Title | Size | Blocks | Blocked by | VK simple_id | VK uuid |
|---|---|---|---|---|---|---|
| T1 | agent-shell T1: workspace setup (Bun + Hono + Vite skeleton) | S | T2 | — | VIB-99 | `7c32cdcb-a011-4bc4-ab14-23e48b0dba4b` |
| T2 | agent-shell T2: backend process spawner + stream-json parser | S | T3 | T1 | VIB-100 | `983af76e-8e4f-44e2-8aeb-c1de2e945744` |
| T3 | agent-shell T3: backend AG-UI emitter over SSE | S | T4 | T2 | VIB-101 | `9b0b385e-2eb8-48d4-9657-4444c630028c` |
| T4 | agent-shell T4: frontend useAgentShellRuntime (assistant-ui ExternalStoreRuntime) | S | T5, T6 | T3 | VIB-102 | `b37677a3-9257-44b5-9336-f3c68bfaaa5a` |
| T5 | agent-shell T5: frontend message rendering (markdown + thinking + tool placeholder) | S | T7 | T4 | VIB-103 | `64ca646a-341c-4662-aba1-0291a34d45fc` |
| T6 | agent-shell T6: frontend composer wiring (send + cancel) | XS | T7 | T4 | VIB-104 | `195b6cb2-f0bf-4508-b630-04c60eef3aa5` |
| T7 | agent-shell T7: E2E Playwright with mocked stream-json fixture | S | T8 | T5, T6 | VIB-105 | `f733e973-28eb-4c04-a6dc-901458192a3a` |
| T8 | agent-shell T8: docs + side-by-side runbook + cloc gate | XS | — | T7 | VIB-106 | `ca7d1ca9-4f97-4834-9967-fb8006a5554b` |

**Tracker relationships**: blocking edges T1→T2, T2→T3, T3→T4, T4→T5, T4→T6,
T5→T7, T6→T7, T7→T8 are recorded in Vibe Kanban via
`mcp__vibe_kanban__create_issue_relationship` (relationship_type: `blocking`).

## Effort Estimate

| Size | Days |
|---|---|
| XS | < 1 day (≈ 2-3h) |
| S | 1-3 days |

Total estimate: ~10 working days for a single agent (or ~2 weeks if T5/T6
run in parallel).

## Quality Gates Per Task

Each task spec carries its own `Validation` block listing the verification
commands. Standard gates that apply to every task:

- `bun run check` (TypeScript strict) at `experiments/agent-shell/` root
  passes.
- `bun run lint` (or `pnpm exec eslint .`) passes.
- The dev server (`bun run dev`) starts without unhandled errors.
- A short manual smoke test described in the task spec (e.g., for T2:
  feeding a fixture line through the parser via a one-shot test script).

T7 adds: `bunx playwright test` (or equivalent) green.

T8 adds: `cloc` figure in 500–2000 range; if not, the gap is justified or
remediated before T8 closes.

## Implementation Discipline (applies to every task)

Every implementation agent dispatched against a sub-issue MUST:

1. Read `02-technical-design.md` (this design) and the per-task spec
   under `tasks/` before writing code.
2. Run the "verification commands" listed in the task's Validation block
   before declaring done.
3. Verify Bun is installed locally (`bun --version`); if absent, follow the
   T1 install instructions before proceeding.
4. Use `WebSearch` / `WebFetch` for any uncertain library API behavior
   rather than guessing — see the "no preassumptions" working norm in
   `vibe-kanban/CLAUDE.md` § HoliCode Workflow.
5. Confine code changes to `experiments/agent-shell/**` and the
   `.holicode/state/**` files. Do not modify VK code, generated types,
   or other crates/packages.
6. Conventional Commits with `Refs: VIB-98` and the sub-issue's simple_id
   in the trailer (e.g., `Refs: VIB-98, VIB-XXX`).

## Per-task specs

See `tasks/`:

- `tasks/T1-workspace-setup.md`
- `tasks/T2-backend-spawn-and-parser.md`
- `tasks/T3-backend-agui-sse.md`
- `tasks/T4-frontend-runtime.md`
- `tasks/T5-frontend-rendering.md`
- `tasks/T6-frontend-composer.md`
- `tasks/T7-e2e-playwright.md`
- `tasks/T8-docs-side-by-side.md`
