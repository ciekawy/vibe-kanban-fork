# B1 — Settings Persistence

**Scope:** agent-shell PoC v0.1 (localhost-only, in-memory + JSONL, single
session) with a forward-looking eye on v0.2+ (multi-CLI, HITL, worktrees,
multi-session). Lens: KISS / DRY / lightness / decoupling / reasonable SOLID.

**Builds on:** VIB-52 area-e (multi-user platform) for the auth/sync angle and
area-f (application shell) for the storage-vs-WebSocket-scratch lessons. This
document narrows that work to *settings only* at PoC scale.

---

## 1. Settings scopes — taxonomy

| Scope | Examples | Lifetime | Owner | Sync need |
|---|---|---|---|---|
| **Per-device** | UI density, theme, sidebar widths, dismissed banners | Browser-lifetime; survives across users on the same browser | Browser | None (purely local) |
| **Per-user (global prefs)** | Default executor (Claude Code / Codex / etc.), default model, API keys, default reasoning effort | User-lifetime | Server (or local file in single-user mode) | Across devices for that user |
| **Per-workspace** | cwd, pinned executor, executor-specific args, env overrides, workspace-level CLAUDE.md/AGENTS.md links | Lives with the workspace/repo | Workspace dir or DB row keyed by workspace | None for v0.1 (single workspace) |
| **Per-session** | Per-conversation model override, reasoning-effort bump, "include this file in context" toggles | Session-lifetime | Session record (DB row / JSONL frontmatter) | N/A — bound to the session |
| **Per-CLI executor** | Path to binary, version pin, custom flags, auth token location, capability flags (HITL? streaming?) | Executor-lifetime | DB row / JSON file keyed by CLI id | Across user's devices (eventually) |

### Which apply to agent-shell v0.1

v0.1 is single-user, localhost, single-session. That collapses the matrix:

- **Keep**: per-device (theme/density), per-user (executor default, model,
  API keys), per-CLI (one config blob per supported CLI — even at v0.1 you
  will have *at least* Claude Code, so pre-figure the shape).
- **Defer**: per-workspace (collapses to "cwd" — one field on user prefs in
  v0.1), per-session overrides (in v0.1 a session inherits user defaults; the
  override UI is a v0.2 feature).
- **Skip until v0.2+**: real multi-workspace, multi-user, role-based scopes,
  server-synced cross-device.

The trap to avoid: treating "session" as a settings scope at v0.1. The only
persistent-settings concepts are **user prefs** and **per-CLI executor
config**. Session-level knobs are runtime args, not settings.

---

## 2. Storage options matrix

| Option | Pros | Cons | When to use |
|---|---|---|---|
| **localStorage** | Trivial sync API, ubiquitous, ~5 MB. Works perfectly with Zustand `persist`. | Sync API blocks the main thread for large payloads; ~5 MB cap; string-only; no querying; no transactions. | Per-device UI state (theme, panel widths, last-opened tab). |
| **IndexedDB (via Dexie)** | Async, large quota, structured, indexable, transactional. | Async API trickier with React mounts; needs a schema; rehydration race conditions if persisted Zustand stores point at it. | Chat history, attachments. **Overkill for plain settings.** |
| **JSON / TOML / YAML file on disk** | Human-readable, git-ignorable, easy to seed/dump for support, atomic writes via tmp+rename, trivial to swap in tests. | No SQL queries; no transactions across multiple files; concurrent-write hazards if multi-process. | **Per-user prefs, per-CLI configs, API keys at v0.1** (single small blob, rewrites are fine). Also operator config (port, host, log level). |
| **Server SQLite (`bun:sqlite`)** | Single file; full SQL; transactional; ideal for localhost; one source of truth across browser tabs and across the journal/sessions/settings. | Requires the backend to be running (free here — agent-shell already needs it). | **v0.2+ unified store** that absorbs settings + B2's `events` table + sessions + tracker mappings in one DB. Excluded from v0.1 per the agent-shell README's "no SQLite at v0.1" constraint. |
| **Server-synced (Postgres / Supabase / ElectricSQL)** | Multi-device, RLS, real-time sync. | Auth, infra, ops, schema migrations, network failures, cost. Pure overhead at localhost scale. | v0.2+ if/when multi-device sync becomes a real requirement. **Skip for v0.1.** |
| **CRDT-synced (Yjs / Loro / Automerge)** | Conflict-free offline edits, great for collaborative state. | Complex, opaque to ops, hard to query/back-up. Settings rarely have concurrent-edit conflicts. | Skip — wrong tool for non-collaborative key-value. |

### Concrete v0.1 picks

The agent-shell README explicitly excludes SQLite from v0.1 ("In-memory
state + JSONL session log files (no SQLite)"). B1 honors that by keeping
v0.1 settings out of any DB:

- **Server (Bun)**: a single JSON file at `~/.agent-shell/config.json`
  holding `{ schemaVersion, userPrefs, executors: { [cli_id]: { ... } } }`.
  Read once on boot, written atomically (write-tmp-then-rename) on each
  PATCH. No SQLite, no migrations table, no transactions — a settings
  blob is small enough that file-level rewrites are fine.
- **Backend exposes**: `GET /api/settings`, `PATCH /api/settings`,
  `GET /api/executors/:id`, `PATCH /api/executors/:id`. SSE is *not* needed
  for settings — change rate is human-scale.
- **Browser**: a Zustand store mirrors server settings (loaded on app boot,
  written-through via PATCH, optimistic UI). **localStorage holds *only*
  per-device UI state** (`theme`, `density`, `lastTab`).
- **No IndexedDB, no SQLite** at v0.1. SQLite is the v0.2 upgrade target
  alongside B2's promotion of `events.log` into an `events` table — the
  two land together so there is exactly one DB, not two.

---

## 3. Schema versioning + migrations

Three viable layers, increasing in weight:

### A. Zustand `persist` `version` + `migrate` (browser side)

```ts
persist(store, {
  name: 'agent-shell-ui',
  version: 2,
  migrate: (state, fromVersion) => {
    if (fromVersion === 0) state = { ...state, density: 'comfortable' };
    if (fromVersion === 1) state = { ...state, theme: state.darkMode ? 'dark' : 'light' };
    return state;
  },
})
```

Sufficient for **per-device UI state only**. The `migrate` function runs once
when the persisted version mismatches. Ladder-style migrations (run all newer
migrations sequentially) are idiomatic — see Zustand discussion #984.

### B. Zod schemas + parse-and-default on read (server side)

The same shape works for both v0.1 (JSON file on disk) and v0.2+ (a row
in SQLite); only the *read* primitive differs.

- Store settings as a single JSON blob (the file at v0.1, or a
  `settings_json` column at v0.2+) **plus** a `schemaVersion` integer
  alongside.
- On read: `Settings.parse(JSON.parse(blob))` with a zod schema that has
  `.default()` for every new field.
- On version bump: a small `migrations[fromVersion](rawJson) -> rawJson`
  function chain, run before `parse`.
- Schema version is bumped explicitly in code; migrations are checked-in
  TS files indexed by version.

This avoids the SQLx/Drizzle/Prisma migration dance for what is effectively a
key-value blob. The JSON blob is fine because settings are small (~kilobytes),
read on app boot, and not query targets.

### C. Real DDL migrations (Drizzle / Kysely / raw SQL) — v0.2+

Once tables become more relational (multi-workspace, multi-session,
multi-user), move to Drizzle migrations or similar. Don't pay this cost in
v0.1.

### Recommendation for v0.1

- **Per-device store**: Zustand `persist` `version` + `migrate` (free,
  idiomatic).
- **Server-side**: zod schema + `schemaVersion` column + a tiny
  `migrations.ts` file. ~30 lines.
- **Per-CLI executors**: same pattern, one zod schema per executor,
  discriminated by `cli_id`.

The discipline that matters more than the tool: every migration must
round-trip through tests, and **never delete fields** — mark them deprecated
and ignore on parse, so a downgrade doesn't lose data.

---

## 4. Sync strategy

For an agent-shell-shaped app, only two strategies are realistic:

1. **Server-authoritative, optimistic client** — Zustand store seeded by
   `GET /api/settings` on boot; mutations PATCH the server, optimistically
   update the store, rollback on error. This is what LobeChat's docs describe
   ("optimistic and local-first: check equality, update store, then persist").
   **Pick this for v0.1.**
2. **Local-first with eventual server sync** — store mutations land in
   IndexedDB first; a background worker syncs to the server when online.
   Justified only if you need offline editing of settings. agent-shell is
   localhost — the server is *already on the same box*. **Skip.**

CRDT-based settings sync (Loro, Yjs) is over-engineering for non-collaborative
key-value data. Settings don't have merge conflicts in practice — last-writer-
wins on a per-field basis is fine.

For multi-tab consistency on the same device (v0.1 nice-to-have): use a
`BroadcastChannel` to fan settings updates across tabs after a successful
PATCH. ~15 lines.

---

## 5. Reference-project deep-dives

### LibreChat

- **Scope**: per-user prefs (memory toggles, model defaults), admin/global
  config in `librechat.yaml` + `.env`, role schema for ACL.
- **Storage**: MongoDB document model — schemaless on the wire, app-level
  enforcement.
- **Schema**: explicit migration scripts (`migrate-agent-permissions.js`,
  `migrate-prompt-permissions.js`); v0.6.0 moved balance/transaction settings
  from env to YAML — illustrating that scope migrations happen *across* the
  storage layers, not only within one.
- **Sync**: server-authoritative; client fetches on demand. No cross-device
  CRDT layer.
- **Lesson for agent-shell**: a YAML config (`agent-shell.yaml`) for
  operator/global knobs + DB for user prefs is a clean split. **Borrow the
  split, skip Mongo.**

### LobeChat

- **Scope**: three-layer hierarchy — global/server-level (env vars), per-user
  (DB-persisted), per-session/UI (browser transient).
- **Storage**: client-default IndexedDB via Dexie (7 tables); optional
  server-side Postgres deployment for multi-device.
- **Schema**: Dexie's progressive `version(N).stores(...)` pattern, with
  custom upgrade logic on v4. Idiomatic Dexie migrations.
- **Sync**: SWR-based one-shot fetch on mount. Optimistic client-local writes
  to localStorage for UI. Cross-device only via opt-in server DB.
- **Lesson for agent-shell**: the three-layer scope split is exactly right.
  Their use of localStorage *only* for UI state and IndexedDB for content is
  the clean pattern. **Borrow the scope taxonomy. Skip IndexedDB on the
  client — settings live on the server (a JSON file at v0.1, SQLite at
  v0.2+) since we already have a backend process.**

### Open WebUI

- **Scope**: dual-layer — global/admin (env vars + optional DB persistence)
  and per-user (UI prefs in `users` table). Admin-only mutation endpoints,
  user reads via `get_verified_user`.
- **Storage**: SQLite default (single-node), Postgres for production; binary
  blobs in FS or S3. `PersistentConfig` class merges env + DB with DB
  precedence.
- **Schema**: `ENABLE_DB_MIGRATIONS` flag; specifics not exposed publicly.
- **Sync**: Redis pub-sub for distributed config updates across instances
  (irrelevant for a single localhost PoC).
- **Lesson for agent-shell**: the env-var-as-default + DB-as-override hybrid
  (`PersistentConfig`) is a clean pattern when you want zero-config first run
  with runtime tuning later. **Borrow the precedence rule (env > DB > code
  default for *operator* knobs; DB > code default for *user* prefs).**

### AionUI

- **Scope**: per-CLI configs (Claude Code, Codex, Gemini CLI, Qwen, Goose,
  Auggie, OpenCode, etc.) — each CLI has its own config block.
- **Storage**: local SQLite (Electron app) for conversation data; per-CLI
  configuration via wiki-documented installation guides. Implementation
  specifics not publicly exposed.
- **Schema**: not publicly documented.
- **Sync**: explicitly local-only ("conversation data is stored in a local
  SQLite database and will not be uploaded to any server").
- **Lesson for agent-shell**: the per-CLI scoping concept is the most
  relevant takeaway — agent-shell will need a similar pattern. **Recommended
  shape: an `executors` table with `(cli_id, config_json, schemaVersion)`
  rows**, and discriminated-union zod schemas keyed on `cli_id`. This avoids
  both the "one giant settings blob" anti-pattern and the "one table per CLI"
  sprawl.

### big-AGI

- **Scope**: per-device (browser-local) for conversations, personas, prefs;
  optional per-user when "Pro Sync" is enabled.
- **Storage**: localStorage for API keys + small settings; IndexedDB for chat
  history + larger files. Optional Postgres + Supabase RLS for multi-device.
- **Schema**: not publicly documented; opt-in sync uses a generated device ID.
- **Sync**: deliberately optional — local-first, server is purely a relay.
- **Lesson for agent-shell**: validates the principle that **sync should be
  opt-in, not the default**. v0.1 should be entirely local, with the door open
  to add a server-replica feature later **without redesigning the local
  store**.

---

## 6. Decision

### Recommended for agent-shell v0.1 PoC

- **Storage layout** (honoring the README's "no SQLite at v0.1" constraint):
  - Server: a single JSON file `~/.agent-shell/config.json` holding
    `{ schemaVersion, userPrefs, executors: { [cli_id]: {...} } }`. Atomic
    writes via write-tmp-then-rename. No DB.
  - Browser: Zustand store seeded from `GET /api/settings`; **localStorage
    only for per-device UI state** (theme, density, panel sizes).
- **Schema versioning**:
  - Zustand `persist({ version, migrate })` for the localStorage UI store.
  - Zod schemas + a top-level `schemaVersion` field on the JSON blob +
    a `migrations.ts` chain run on app boot. ~30 lines.
- **Sync**: server-authoritative + optimistic client PATCH. `BroadcastChannel`
  for multi-tab fan-out on the same device.
- **Operator config**: a separate `agent-shell.yaml` (or `.env`) for ports,
  host, log level — distinct from `config.json` because operator knobs
  shouldn't be edited via the API. Precedence: env > yaml > code default.

### Defer to v0.2+

- **SQLite (`bun:sqlite`)** as the unified store: settings + B2's
  `events` table + sessions + tracker mappings. Lands once with B2's DB
  promotion so there is exactly one database, not two.
- Per-session override UI (model / effort).
- Per-workspace registry (multi-cwd).
- Cross-device sync (opt-in, similar to big-AGI's Pro Sync; could be
  Supabase + auth — see B2 for the realtime side).
- Real DDL migrations (Drizzle / Kysely) when relational complexity warrants.
- Admin/global vs user separation (Open WebUI's PersistentConfig pattern) —
  only when multi-user lands.

### SKIP (do not build, even in v0.2)

- CRDT sync for settings — wrong tool for non-collaborative key-value.
- IndexedDB for *settings* (settings live on the server config.json at
  v0.1, in SQLite at v0.2+; IndexedDB may have a place for chat-history
  *content* in a separate B2 decision if JSONL becomes a bottleneck).
- Redis for distributed config — single-node localhost has no need.
- MongoDB-style schemaless wire format — zod at the boundary gives the same
  flexibility with type safety.

### Forward-compatibility hooks worth pre-figuring in v0.1

- Use `cli_id` as a stable string key (e.g. `"claude-code"`, `"codex"`,
  `"gemini"`) — not an integer — so future CLIs slot in without renumbering.
- Always store `schemaVersion` even if it's `1` everywhere — adding it
  later is harder than starting with it.
- Keep settings reads idempotent and side-effect-free (no "lazy migrate on
  read") — explicit migration step on app boot.
- Wrap server settings access behind a `SettingsRepo` interface (one file)
  so the storage backend can swap (SQLite → Postgres) without app churn.

---

## Sources

- [LobeChat: Configuration Management — DeepWiki](https://deepwiki.com/lobehub/lobe-chat/7-configuration-and-settings)
- [Usage of Dexie in LobeChat — Medium / Ramu Narasinga](https://medium.com/@ramunarasinga/usage-of-dexie-an-indexeddb-wrapper-in-lobechat-ea64728e5308)
- [LobeChat self-hosting: server-database deployment](https://lobehub.com/docs/self-hosting/server-database/docker-compose)
- [LibreChat: MongoDB user guide](https://www.librechat.ai/docs/user_guides/mongodb)
- [LibreChat documented user management — DeepWiki](https://deepwiki.com/LibreChat-AI/librechat.ai/8-documented-user-management)
- [Open WebUI: Settings and Configuration — DeepWiki](https://deepwiki.com/open-webui/open-webui/12-settings-and-configuration)
- [Open WebUI: Configuration Management — DeepWiki](https://deepwiki.com/open-webui/open-webui/11-configuration-management)
- [Open WebUI env reference](https://docs.openwebui.com/reference/env-configuration/)
- [AionUI GitHub repo](https://github.com/iOfficeAI/AionUi)
- [AionUI Configuration Guides wiki](https://github.com/iOfficeAI/AionUi/wiki/Configuration-Guides)
- [AionUI overview — DEV.to](https://dev.to/recca0120/aionui-one-interface-for-12-ai-agents-a-free-open-source-cowork-desktop-app-1mf2)
- [big-AGI Data Ownership docs](https://big-agi.com/docs/help-data-ownership)
- [big-AGI Personas issue #35](https://github.com/enricoros/big-AGI/issues/35)
- [Zustand persist middleware reference](https://zustand.docs.pmnd.rs/reference/middlewares/persist)
- [Zustand persist middleware — DeepWiki](https://deepwiki.com/pmndrs/zustand/3.1-persist-middleware)
- [Zustand persist: migrate multiple versions — issue #984](https://github.com/pmndrs/zustand/issues/984)
- [Migrate Zustand local-storage store to a new version — DEV.to](https://dev.to/diballesteros/how-to-migrate-zustand-local-storage-store-to-a-new-version-njp)
- [zustand-indexeddb adapter](https://github.com/zustandjs/zustand-indexeddb)
- [Why Local-First Software Is the Future and its Limitations — RxDB](https://rxdb.info/articles/local-first-future.html)
- VK Area E (multi-user platform) — `docs/research/area-e-multi-user-platform.md`
- VK Area F (application shell) — `docs/research/area-f-application-shell.md`
