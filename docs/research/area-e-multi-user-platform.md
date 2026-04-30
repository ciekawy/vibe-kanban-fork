# Area E — Multi-User Platform Research

Scope: real-time sync, authentication, multi-tenancy, and storage for the
remote/cloud deployment of Vibe Kanban. Date: 2026-04-30.

---

## 1. Executive Summary

- **Keep ElectricSQL for the read-path sync engine, but treat VIB-26 as an
  operational/configuration bug, not a product flaw.** ElectricSQL 1.1+ has
  flat ~6 ms propagation latency, a 100x-faster storage engine, and a
  hardened reliability sprint behind it. Switching to Supabase Realtime
  would be a large step *down* in correctness and scale headroom for VK's
  data-sync use case.
- **Replace the bespoke Rust JWT + OAuth + membership code with `better-auth-rs`
  (Axum-native, plugin architecture, Organization plugin) — or, if the team
  wants to stay even closer to upstream, run Better Auth as a small Node
  sidecar.** This deletes hundreds of lines of custom auth in `crates/remote/src/auth/`
  and gives the project free RBAC, invites, sessions, and provider plumbing.
- **Adopt Postgres Row-Level Security (RLS) as a defence-in-depth layer
  *behind* the existing `RequestContext` checks**, not as a replacement.
  Today VK enforces org/project membership only at the HTTP layer; RLS makes
  the database refuse cross-tenant reads/writes even if a route forgets a
  check.
- **Supabase is the right choice for a brand-new project; it is not the
  right choice as a migration target for VK.** Supabase Realtime's
  `postgres_changes` is a single-threaded WAL fan-out with a known
  per-subscriber RLS bottleneck — it doesn't scale to "every user
  subscribed to every issue/session in their org". Supabase Auth + Storage
  are nice but not worth the rewrite.
- **Hosting fit is fine on Coder/Dokploy.** The current
  `crates/remote/docker-compose.yml` already runs Postgres + Electric +
  Axum; Dokploy has a first-party Supabase template if that path is later
  taken.

Strategic verdict (section 8): **KEEP-ELECTRIC + REPLACE-AUTH + ADD-RLS**.

---

## 2. VK's Current Implementation

Reference: [`crates/remote/AGENTS.md`](../../crates/remote/AGENTS.md),
`crates/remote/src/{app.rs,shapes.rs,auth/,routes/electric_proxy.rs}`.

### Auth
- JWT signed with `VIBEKANBAN_REMOTE_JWT_SECRET`, `require_session`
  middleware, OAuth providers GitHub + Google in `auth/provider.rs`.
- All resource routes do an explicit org/project membership check using
  `RequestContext` from middleware before any DB access.
- Hand-rolled session model. No invites/RBAC framework — roles and
  membership are bespoke tables.

### Multi-tenancy
- Postgres tables for `organizations`, `projects`, `members`, `invites`.
  No RLS — isolation is purely application-layer.
- Mirrors the Plane.so / Linear hierarchy: workspace (org) → project →
  issue/session.

### Real-time sync
- ElectricSQL 1.x as a **read-only** sync layer. 16 `ShapeDefinition<T>`
  consts in `shapes.rs`, scoped by org/project/issue.
- `routes/electric_proxy.rs` auth-gates and forwards `/shape/*` to the
  internal Electric service — Electric is never directly client-reachable.
- Writes go through REST. Each mutation handler returns a `MutationResponse<T>`
  with the Postgres `txid` from `pg_current_xact_id()`. The frontend awaits
  that txid in the Electric stream before dropping optimistic state.

### Storage
- Postgres for remote (logical replication, `electric_sync` REPLICATION
  role). SQLite for local desktop.

### Deployment
- Single Axum binary (port 8081) + Electric (3000, internal) + Postgres
  (5432). Multi-stage Dockerfile, served via `docker-compose.yml`. SPA
  served from `/srv/static`.

### Known issues
- **VIB-26**: 15–20 s lag spikes. Per ElectricSQL docs, `live=true`
  long-poll requests are held open up to **20 s** before returning a
  `200 up-to-date`. The symptom is the Electric long-poll timeout, not
  Electric losing data. This is fixable by switching the proxy to SSE
  (`/v1/shape?...&live=true` over SSE is supported in 1.2) or by reducing
  the timeout server-side.
- **VIB-27**: client base-URL hard-coded — orthogonal to the sync engine.
- **VIB-28**: preview iframe — orthogonal.

---

## 3. Definitive Supabase vs ElectricSQL

### Architectural difference (the core point)

| Dimension | ElectricSQL | Supabase Realtime |
|---|---|---|
| Model | **Shape sync** — declarative subscription that streams a stateful slice of a Postgres table | **Event broadcast** — fan-out of WAL change events over WebSockets |
| Delivery guarantee | At-least-once with sequence numbers; replay on reconnect via shape handle + offset | No history, no guaranteed delivery on reconnect — clients must re-query |
| Scaling model | Per-shape replication, deduped server-side; flat 6 ms latency at hundreds of shapes | One Phoenix process per database, **single thread for `postgres_changes` ordering** |
| Per-subscriber cost | Constant — shapes are shared across subscribers | **Linear in users × changes** — every change is re-checked against every subscriber's RLS |
| Offline / replay | First-class. Clients reconnect with `(shape_handle, offset)` | Not supported; you must rebuild state with a new query |
| Maturity (2026) | 1.1 (Aug 2025) added 100x-faster storage, 5x improvement at 1500 shapes; 120-day reliability sprint completed; production case study Trigger.dev at 20k updates/sec sub-100 ms | Mature WS infra (Phoenix), but Supabase itself recommends Broadcast over `postgres_changes` for scale |

Sources: [ElectricSQL benchmarks](https://electric-sql.com/docs/reference/benchmarks),
[Electric 1.1 release](https://electric-sql.com/blog/2025/08/13/electricsql-v1.1-released),
[Electric reliability sprint](https://electric-sql.com/blog/2025/08/04/reliability-sprint),
[Trigger.dev case study](https://trigger.dev/blog/how-we-built-realtime),
[Supabase Realtime limits](https://supabase.com/docs/guides/realtime/limits),
[Supabase Postgres Changes](https://supabase.com/docs/guides/realtime/postgres-changes),
[Ably competitor analysis](https://ably.com/blog/database-sync-competitor-analysis).

### Latency, specifically

- ElectricSQL: 6 ms (3 ms Postgres write + 3 ms propagation) measured at
  the engine. End-user-perceived latency is dominated by network +
  long-poll holding window.
- Supabase Realtime: <100 ms for delivery once the WAL is decoded, but
  postgres_changes is decoded by a single Elixir process per database;
  throughput is bounded.
- VIB-26's "15–20 s" matches the Electric long-poll timeout exactly. This
  is a configuration knob (switch to SSE; lower `keepalive`); not a sign
  of an architectural problem.

### Verdict for VK's use case

VK syncs **bounded, structured, multi-table state** (issues, workspaces,
sessions, comments, etc.) for **multiple authenticated members of the same
org**. Shape-based replication with txid-coordinated writes is the
correct primitive — that is exactly what Electric is. Supabase's Postgres
Changes was explicitly *not* designed for this; Supabase themselves point
heavy users at Broadcast or at PowerSync.

---

## 4. Real-Time Sync Alternatives Matrix

| Tool | Model | Server | License | Self-host | Offline | Postgres-native | Fit for VK |
|---|---|---|---|---|---|---|---|
| **ElectricSQL** (current) | Shape sync over HTTP | Elixir | Apache-2.0 | Yes (Docker) | Yes | Yes (logical repl.) | **Best fit** — already integrated, txid handshake works |
| Supabase Realtime | WAL broadcast over WS | Elixir/Phoenix | Apache-2.0 | Yes (large stack) | No | Yes | Downgrade — `postgres_changes` doesn't scale per-subscriber |
| PowerSync | Bi-dir Postgres ↔ SQLite | Dart/JVM | OSL-3.0 (clients MIT) | Yes | First-class | Yes | Overkill — VK isn't offline-first; primarily a mobile play |
| Liveblocks | Document/room | Cloudflare Workers (proprietary) | Proprietary | No | Partial | No | Wrong shape — built for cursors/Yjs documents, not list state |
| Convex | Reactive query engine | Convex (Rust) | FSL/source-available | OSS server in beta | Limited | No (own DB) | Would mean replacing Postgres entirely |
| Yjs / Automerge | CRDT documents | Any | MIT | Yes | First-class | No | Wrong shape — CRDTs are for text/doc merge, not relational state |
| Replicache | Client-side mutator framework | Bring-your-own | BSD-3 | Yes | First-class | Backend-agnostic | Now in maintenance mode; superseded by Zero |
| Rocicorp Zero | Sync over IVM | TypeScript | Apache-2.0 | Yes | Yes | Yes | Beta (early 2026); promising but immature |
| PocketBase | Backend-in-a-binary | Go | MIT | Yes | No | SQLite only | Replaces the whole stack — wrong scale |
| Hocuspocus | Yjs WS broker | Node | MIT | Yes | Yes | No (storage-pluggable) | Document-collab tool, not list-state sync |
| Triplit | Schema-first sync | TypeScript | AGPL/commercial | Yes | First-class | No (own DB) | Would mean replacing Postgres |

Sources: [ElectricSQL alternatives doc](https://electric-sql.com/docs/reference/alternatives),
[Liveblocks](https://liveblocks.io/),
[Convex map of sync](https://stack.convex.dev/a-map-of-sync),
[Zero roadmap](https://zero.rocicorp.dev/docs/roadmap),
[PocketBase](https://pocketbase.io/),
[Triplit 1.0](https://www.triplit.dev/blog/triplit-1.0).

---

## 5. Auth Alternatives Matrix

| Tool | Lang | License | Multi-tenant orgs | OAuth (GitHub/Google) | RBAC | Fits Axum/Rust |
|---|---|---|---|---|---|---|
| **Better Auth + better-auth-rs** | TS / Rust | MIT | Built-in **Organization plugin** | Yes | Yes | **Yes** — Rust port runs natively on Axum |
| Lucia | TS | MIT (deprecated late-2025) | DIY | DIY | DIY | No native Rust |
| Logto | TS/Go | MPL-2.0 | Multi-tenant SaaS-grade | Yes | Yes | Sidecar only |
| Supabase Auth (GoTrue) | Go | MIT | Via `auth.users` + RLS | Yes | Via RLS | Sidecar only |
| Authentik | Python | MIT | Yes | Yes | Yes | Sidecar; heavy (Postgres + Redis) |
| Keycloak | Java | Apache-2.0 | Yes (realms) | Yes | Yes | Sidecar; very heavy |
| Casdoor | Go | Apache-2.0 | Yes | Yes (large catalogue) | Yes | Sidecar |
| Hanko | Go | AGPL-3.0/commercial | Limited | Yes | Limited | Sidecar — passkey-first |
| WorkOS | Proprietary | SaaS only | Yes | Yes | Yes | Sidecar; not self-hostable |

Sources: [Better Auth Organization plugin](https://better-auth.com/docs/plugins/organization),
[better-auth-rs on crates.io](https://crates.io/crates/better-auth),
[better-auth-rs GitHub](https://github.com/better-auth-rs/better-auth-rs),
[Logto](https://logto.io/),
[Authentik vs Authelia vs Keycloak](https://blog.elest.io/authentik-vs-authelia-vs-keycloak-choosing-the-right-self-hosted-identity-provider-in-2026/),
[Casdoor](https://github.com/casdoor/casdoor),
[Hanko](https://github.com/teamhanko/hanko).

Lucia is effectively dead (the maintainer announced wind-down in 2024 and
it's now archived; the community successor is Better Auth). Hanko is
passkey-focused; not the cheapest swap-in. Keycloak/Authentik are
enterprise-heavy. Better Auth is the only one with both an Axum-native
Rust port and a first-party Organization/Invite/RBAC plugin.

---

## 6. Recommended Stack for VK

| Layer | Choice | Notes |
|---|---|---|
| Sync (read path) | **ElectricSQL 1.2+** with **SSE mode** for the proxy | Fixes VIB-26 long-poll timeout symptom |
| Writes | Keep REST + `MutationResponse<T>` txid handshake | Already correct; matches the TanStack DB pattern |
| Auth | **better-auth-rs** in `crates/remote` | Replaces `auth/jwt.rs`, `auth/provider.rs`, `auth/session.rs` and the bespoke invite/membership code |
| Tenancy | Better Auth Organization plugin **+ Postgres RLS** | RLS as defence-in-depth on `org_id`/`project_id` |
| Storage (data) | Postgres (remote) / SQLite (local) | Unchanged |
| Storage (blobs) | Keep R2 (already in `AppState`) | Unchanged |
| Hosting | Dokploy compose stack | Already aligned |

This is a **subtractive** plan: it removes hand-rolled code without
replacing the core engine.

---

## 7. Multi-Tenancy Pattern

Adopt the Plane.so / Linear hierarchy that VK already mirrors —
**Organization → Project → Issue/Session/Workspace** — and apply two
changes:

1. **Move membership/role/invite tables under Better Auth's Organization
   plugin schema.** This gives invites, role hierarchies, and seat
   management for free.
2. **Add RLS policies on every tenant-scoped table** keyed off
   `current_setting('vk.org_id')` (set per-request from the JWT). Even
   when a route forgets to check membership, the DB rejects the read.
   This is the standard Supabase pattern — except VK runs it itself rather
   than via PostgREST.

Sources: [Multi-tenant RLS on Supabase](https://www.antstack.com/blog/multi-tenant-applications-with-rls-on-supabase-postgress/),
[Supabase RLS best practices](https://makerkit.dev/blog/tutorials/supabase-rls-best-practices),
[Plane core concepts](https://docs.plane.so/introduction/core-concepts).

Caveat: **Electric shapes bypass RLS** by design (they read via logical
replication using a privileged role). RLS is therefore protection for the
*write path and any non-Electric reads*; the Electric proxy must keep its
existing org/project gating. Treat the two layers as complementary.

---

## 8. Strategic Verdict

**KEEP-ELECTRIC + REPLACE-AUTH + ADD-RLS.**

Reasoning:

1. ElectricSQL is the single component most aligned with VK's data shape
   (multi-table relational sync with replay). Replacing it would be a
   migration *to* a less-suitable model (event broadcast) with no win on
   latency or operability.
2. VIB-26 is a configuration bug (long-poll timeout) — fix the proxy or
   switch to SSE; do not blame the engine.
3. The bespoke auth/invite/membership code in `crates/remote/src/auth/`
   is the real liability — it's exactly what Better Auth's Organization
   plugin solves, and `better-auth-rs` lets us keep Axum.
4. Adopting Postgres RLS is cheap insurance — additive, doesn't require
   rewriting existing handlers, and converges the architecture toward the
   Supabase pattern *without* the migration cost.

When **NOT** to follow this verdict:
- If VK pivots to mobile/offline-first: re-evaluate PowerSync.
- If VK pivots to AI-agent rooms with shared documents: re-evaluate
  Liveblocks/Yjs alongside Electric.
- If the team wants a single-vendor hosted experience and is willing to
  rebuild the read path: Supabase + PowerSync is a defensible alternative
  stack.

---

## 9. Migration Effort Estimate

Engineer-week estimates assume one full-time engineer familiar with the
codebase.

| Workstream | Effort | Notes |
|---|---|---|
| Fix VIB-26 (Electric SSE / lower long-poll timeout) | **0.5 wk** | Config + small change to `routes/electric_proxy.rs` |
| Adopt `better-auth-rs`, port JWT/OAuth | **2 wk** | New schema, new middleware, route shim, OAuth re-wire |
| Migrate orgs/projects/members/invites to Better Auth Organization plugin | **2 wk** | Data migration script + read/write shims; keep old tables until cut-over |
| Add RLS policies + per-request `SET LOCAL vk.org_id` | **1 wk** | Policies on all tenant-scoped tables; integration tests |
| Frontend: swap auth client (better-auth React) | **1 wk** | `packages/remote-web` |
| Buffer / test / docs | **1.5 wk** | |
| **Total** | **~8 person-weeks** | |

Compare with the alternatives:

- **Migrate to Supabase**: ~12–16 weeks. Requires re-writing the read path
  (Electric → Realtime), the auth layer, and reworking tenancy as RLS
  policies. Plus operational risk on `postgres_changes` scale.
- **Do nothing**: VIB-26 stays, custom auth keeps growing.

---

## 10. Risks

- **Electric and BloopAI wind-down.** ElectricSQL is independent of BloopAI
  — the project is venture-backed (ElectricSQL Inc.) and has shipped 1.1
  and a public reliability sprint in 2025. Risk is moderate; mitigation is
  that Electric is Apache-2.0 and runs as a sidecar — VK could fork or
  freeze a version.
- **`better-auth-rs` is younger than the TS reference.** It is a
  community Rust port of Better Auth, not a first-party Anthropic-grade
  artifact. Mitigation: pin a known-good version; fall back to Better
  Auth as a Node sidecar (bigger Docker image, same behaviour).
- **RLS performance.** Forgetting to index columns referenced in policies
  is the most common foot-gun. Mitigation: explicit `WHERE org_id = ?`
  in queries (don't rely solely on RLS for filtering), index `org_id`,
  `project_id`.
- **Electric does not enforce tenancy.** RLS does not protect Electric
  shapes — the proxy is still load-bearing. Any new shape requires the
  matching auth check in `electric_proxy.rs`. This is already the
  documented pattern, just worth re-stating.
- **Long-poll vs SSE infra.** If Dokploy's reverse proxy buffers SSE,
  switching modes can introduce its own head-of-line problem. Validate in
  staging with the actual ingress.
- **Schema migration of org/member tables** to Better Auth's shape is
  irreversible without a backup. Standard mitigation: dual-write window +
  shadow read.

---

## Sources (consolidated)

- [ElectricSQL benchmarks](https://electric-sql.com/docs/reference/benchmarks)
- [Electric 1.1 storage release](https://electric-sql.com/blog/2025/08/13/electricsql-v1.1-released)
- [Electric 120-day reliability sprint](https://electric-sql.com/blog/2025/08/04/reliability-sprint)
- [Electric HTTP API + live long-poll docs](https://electric-sql.com/docs/api/http)
- [Electric troubleshooting guide](https://electric-sql.com/docs/guides/troubleshooting)
- [Electric alternatives doc](https://electric-sql.com/docs/reference/alternatives)
- [Trigger.dev Electric case study](https://trigger.dev/blog/how-we-built-realtime)
- [TanStack DB + ElectricSQL (Neon blog)](https://neon.com/blog/tanstack-db-and-electricsql)
- [Supabase Realtime limits](https://supabase.com/docs/guides/realtime/limits)
- [Supabase Realtime benchmarks](https://supabase.com/docs/guides/realtime/benchmarks)
- [Supabase postgres_changes](https://supabase.com/docs/guides/realtime/postgres-changes)
- [Supabase Self-Hosting Docker](https://supabase.com/docs/guides/self-hosting/docker)
- [Self-hosting Supabase with Dokploy](https://massivegrid.com/blog/self-hosting-supabase-with-dokploy/)
- [Dokploy Supabase template](https://docs.dokploy.com/docs/templates/supabase)
- [Ably DB-sync competitor analysis](https://ably.com/blog/database-sync-competitor-analysis)
- [Convex map of sync](https://stack.convex.dev/a-map-of-sync)
- [Liveblocks](https://liveblocks.io/)
- [Rocicorp Zero roadmap](https://zero.rocicorp.dev/docs/roadmap)
- [PowerSync + Supabase](https://www.powersync.com/blog/offline-first-apps-made-simple-supabase-powersync)
- [PocketBase](https://pocketbase.io/)
- [Triplit 1.0](https://www.triplit.dev/blog/triplit-1.0)
- [Better Auth Organization plugin](https://better-auth.com/docs/plugins/organization)
- [better-auth-rs (crates.io)](https://crates.io/crates/better-auth)
- [better-auth-rs GitHub](https://github.com/better-auth-rs/better-auth-rs)
- [Authentik vs Authelia vs Keycloak (2026)](https://blog.elest.io/authentik-vs-authelia-vs-keycloak-choosing-the-right-self-hosted-identity-provider-in-2026/)
- [Casdoor](https://github.com/casdoor/casdoor)
- [Hanko](https://github.com/teamhanko/hanko)
- [Logto](https://logto.io/)
- [Multi-tenant RLS on Supabase (AntStack)](https://www.antstack.com/blog/multi-tenant-applications-with-rls-on-supabase-postgress/)
- [Supabase RLS best practices (Makerkit)](https://makerkit.dev/blog/tutorials/supabase-rls-best-practices)
- [Plane core concepts](https://docs.plane.so/introduction/core-concepts)
