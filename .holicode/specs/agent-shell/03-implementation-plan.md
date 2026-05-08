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
| T1 | agent-shell T1: workspace setup (Bun + Hono + Vite skeleton) | S | T2 | — | _filled in Phase 5_ | _filled in Phase 5_ |
| T2 | agent-shell T2: backend process spawner + stream-json parser | S | T3 | T1 | _filled in Phase 5_ | _filled in Phase 5_ |
| T3 | agent-shell T3: backend AG-UI emitter over SSE | S | T4 | T2 | _filled in Phase 5_ | _filled in Phase 5_ |
| T4 | agent-shell T4: frontend useAgentShellRuntime (assistant-ui ExternalStoreRuntime) | S | T5, T6 | T3 | _filled in Phase 5_ | _filled in Phase 5_ |
| T5 | agent-shell T5: frontend message rendering (markdown + thinking + tool placeholder) | S | T7 | T4 | _filled in Phase 5_ | _filled in Phase 5_ |
| T6 | agent-shell T6: frontend composer wiring (send + cancel) | XS | T7 | T4 | _filled in Phase 5_ | _filled in Phase 5_ |
| T7 | agent-shell T7: E2E Playwright with mocked stream-json fixture | S | T8 | T5, T6 | _filled in Phase 5_ | _filled in Phase 5_ |
| T8 | agent-shell T8: docs + side-by-side runbook + cloc gate | XS | — | T7 | _filled in Phase 5_ | _filled in Phase 5_ |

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
