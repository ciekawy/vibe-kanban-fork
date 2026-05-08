# T1 — agent-shell workspace setup (Bun + Hono + Vite skeleton)

| Field | Value |
|---|---|
| Issue | _filled in Phase 5_ |
| Parent | VIB-98 |
| TD | TD-001 §1, §2, §5 |
| Story | STORY-01, STORY-03 |
| Type | architectural |
| Size | S (1-2 days) |
| Status | active |
| Components | `experiments/agent-shell/{package.json,tsconfig.base.json,server/main.ts,web/{index.html,main.tsx,App.tsx}}` |

## Description

Stand up the bare runnable scaffold for `experiments/agent-shell/`: Bun is
the runtime for the backend (Hono server) and the dev driver; Vite drives
the frontend with HMR. The end state is: `bun run dev` starts both sides
and a browser opening `http://localhost:5180` shows a "Hello, agent-shell"
page that has fetched a `GET /api/health` from the backend.

No real LLM behavior. Goal is **runnable scaffold** + **documented
prerequisites** + **passing TypeScript strict + ESLint** at the
`experiments/agent-shell/` root.

## Files to Create

```
experiments/agent-shell/
├── package.json
├── tsconfig.base.json
├── tsconfig.server.json
├── tsconfig.web.json
├── .gitignore
├── .eslintrc.cjs              (or eslint.config.js)
├── vite.config.ts
├── server/
│   ├── main.ts                (Hono app + Bun.serve, GET /api/health)
│   └── env.ts                 (typed env reader)
├── web/
│   ├── index.html
│   ├── main.tsx
│   ├── App.tsx                (renders "Hello, agent-shell" + health-fetch result)
│   └── style.css              (or tailwind.css if Tailwind is added)
└── shared/
    └── agui-types.ts          (initial empty placeholder; T3 fills it)
```

`README.md` already exists; T1 does not modify it. T8 expands it.

## Files to Modify

- `experiments/agent-shell/README.md` — add a single short "Getting started"
  section pointing at `bun run dev` (the rest stays for T8).

## Implementation Steps

1. Create `package.json` with:
   - `"name": "@vibe-kanban/agent-shell"` (private)
   - `"private": true`
   - `"type": "module"`
   - `"engines": { "bun": ">=1.1.0", "node": ">=20" }`
   - dev/build/check/lint scripts (see "Scripts" below)
   - dependencies: `hono`, `@assistant-ui/react`, `react`, `react-dom`,
     `react-markdown`
   - devDependencies: `@types/react`, `@types/react-dom`,
     `@types/bun`, `typescript`, `vite`, `@vitejs/plugin-react`,
     `eslint`, `@typescript-eslint/parser`,
     `@typescript-eslint/eslint-plugin`,
     `@playwright/test` (for T7 — install at T1 to keep one install pass)
   - **Verify exact versions** at install time; do not guess from training
     data. Use `bun add` / `bun add -D` and accept whatever resolves.
2. `tsconfig.base.json`: TS strict, ESM, target ES2022, paths for `~shared/*`
   alias.
3. `tsconfig.server.json` + `tsconfig.web.json` extend base, scope to
   `server/**` + `shared/**` and `web/**` + `shared/**` respectively.
4. `vite.config.ts`: dev port `5180`, proxy `/api` → `http://localhost:5181`,
   React plugin enabled, root = `web/`, `build.outDir = "dist/web"`.
5. `server/env.ts`: read `BACKEND_PORT` (default 5181), `FRONTEND_PORT`
   (default 5180), `CLAUDE_BIN` (default `claude`), `CLAUDE_MODEL`
   (optional), `AGENT_SHELL_MOCK_FIXTURE` (optional, for T7).
6. `server/main.ts`: build a Hono app with one route
   `app.get('/api/health', c => c.json({ ok: true, version: pkg.version }))`,
   serve via `Bun.serve({ port: env.BACKEND_PORT, fetch: app.fetch })`.
7. `web/main.tsx` + `App.tsx`: render `"Hello, agent-shell — backend says: <health JSON>"`
   after a `fetch('/api/health')` on mount. No assistant-ui yet.
8. `.gitignore`: `node_modules`, `dist`, `.sessions`, `.bun-cache`,
   `*.tsbuildinfo`.
9. `.eslintrc.cjs`: minimal config (TS + React), `"no-console": "warn"`.
10. Verify Bun is available; if not, document install path. Add a small
    `scripts/check-bun.sh` (or inline check in `bun run dev`) that fails
    fast with a message: "agent-shell requires Bun ≥ 1.1.0; install via
    `curl -fsSL https://bun.sh/install | bash`".
11. README "Getting started" snippet (3-5 lines): install Bun, `bun
    install`, `bun run dev`, open `http://localhost:5180`.

## Scripts (in package.json)

```jsonc
{
  "scripts": {
    "dev": "bun run dev:backend & bun run dev:web",
    "dev:backend": "bun --hot server/main.ts",
    "dev:web": "vite",
    "build": "vite build",
    "check": "tsc -p tsconfig.server.json --noEmit && tsc -p tsconfig.web.json --noEmit",
    "lint": "eslint . --ext .ts,.tsx",
    "test:e2e": "playwright test"
  }
}
```

(The `&` may not be ideal cross-platform; if `concurrently` is needed,
add it as a dev dep. Verify on the dev host.)

## Acceptance Criteria

- [ ] `bun install` at `experiments/agent-shell/` completes successfully.
- [ ] `bun run check` passes (TypeScript strict, both server + web tsconfigs).
- [ ] `bun run lint` passes (no warnings on a clean tree).
- [ ] `bun run dev` starts both backend (port 5181) and frontend (port 5180)
      without errors.
- [ ] `curl http://localhost:5180/api/health` returns
      `{"ok":true,"version":"<pkg.version>"}` (proxied through Vite to the
      backend).
- [ ] Opening `http://localhost:5180` in a browser shows
      "Hello, agent-shell — backend says: { ok: true, ... }".
- [ ] Editing `web/App.tsx` reloads the browser within ≤ 2s
      (manual stopwatch).
- [ ] Editing `server/main.ts` reloads the backend within ≤ 2s; the page
      fetch on next health-poll shows updated content.
- [ ] `.gitignore` excludes `node_modules`, `dist`, `.sessions`.
- [ ] README has a "Getting started" snippet (≤ 10 lines).

## Validation Commands

```bash
cd experiments/agent-shell
bun --version                  # ≥ 1.1.0
bun install
bun run check
bun run lint
bun run dev &                  # background; check both ports
curl -fsS http://localhost:5180/api/health | jq .
# stop dev server (Ctrl-C or kill the bg job)
```

## Notes / Tips

- If Bun's `--hot` mode is unstable for SSE in a later task, the fallback
  is `bun run` (no `--hot`) + manual restart. For T1 the SSE concern is
  not yet on the table.
- The Vite proxy is what makes `/api/*` hit the backend during dev. In
  prod (not v0.1) the backend would serve `dist/web/` itself; not needed
  now.
- Tailwind is **optional**. Plain CSS keeps the LOC budget tight; if the
  implementer prefers Tailwind, accept the small overhead. Document the
  choice in the README.

## Out of Scope (deferred)

- assistant-ui Thread component (T4 introduces it).
- Any `/api/sessions` route (T2/T3).
- AG-UI types (`shared/agui-types.ts` is empty in T1; T3 fills it).
