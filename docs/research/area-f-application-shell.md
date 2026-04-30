# Area F — Application Shell + Plumbing: Alternatives Research

Scope: web app shell, Tauri wrapper, scratch/draft persistence, ts-rs type bridge, MsgStore pub/sub. The "boring infra" of VK that nonetheless has bug history (VIB-30, VIB-42) and a non-trivial Rust footprint (~46 `MsgStore` call-sites across 10 files; 443-line `generate_types.rs`; ~25 backend crates).

## 1. Executive Summary

- **Keep Rust backend.** For VK's actual workload (subprocess fan-out, WebSocket streaming, SQLite/Postgres reads), the *runtime* difference between Rust and Bun/Node is real but not the bottleneck. The decisive factors are: (a) we already have it, (b) tokio's structured concurrency and arbitrary-payload `MsgStore` are non-trivial to recreate cleanly in Node/Bun, and (c) Rust's memory profile matters when fanning out to dozens of long-lived agent processes. Rewriting is 6-12 months of risk for a marginal user-visible win.
- **Replace `MsgStore` with NATS JetStream** (single-binary, in-process embeddable, message persistence, fan-out replay) when going multi-node; **keep tokio broadcast in-process** for single-binary local mode behind a `MessageBus` trait. PostgreSQL `LISTEN/NOTIFY` is too anemic (8 KB payload cap; doesn't survive reconnects).
- **Drop Tauri.** Replace with PWA + a tiny native-notification shim only where it earns its keep. The Tauri build matrix (msi, dmg, deb, app updater signing, three OS notification modules) is the single largest "non-feature" code surface in `crates/tauri-app/`. PWAs in 2025 cover install, push, file-system access, and offline; the user already flagged Tauri as "may not be must-have."
- **Stay with `ts-rs`.** It works, it's boring, the 443-line generator is mechanical. `specta`/`rspc` are tempting but require touching every handler. Keep it; revisit only if we adopt rspc as part of a broader API redesign.
- **Standardize draft persistence** on Zustand `persist` middleware + a single `useDraft<T>(key)` hook. The current split (server-streamed scratch over WebSocket on local; localStorage on remote) is what causes the VIB-30/42 class of bugs. Pick one source of truth per draft type at the boundary, not at the hook.

## 2. Current Implementation

| Concern | Today |
| --- | --- |
| Web shell | Vite + React + TanStack Router + Tailwind, split across `local-web`, `remote-web`, shared `web-core`/`ui` packages. ~80 dependencies in `local-web/package.json`. |
| Desktop | `crates/tauri-app/` — Tauri 2, custom per-OS notification modules (`linux_notifications.rs`, `macos_notifications.rs`, `windows_notifications.rs`), MSI template, updater signed via minisign. |
| Drafts/scratch | Dual-runtime hook `useScratch`: (a) WebSocket JSON-Patch stream backed by SQLite scratch table on local; (b) localStorage on remote (`useLocalStorageScratch`). Multiple `useXxxScratch` hooks built on top. |
| Type bridge | `ts-rs` derive, single binary `crates/server/src/bin/generate_types.rs` (443 LOC) → `shared/types.ts`. Mirror exists for remote (`remote-generate-types.rs`). |
| Pub/sub | `crates/utils/src/msg_store.rs` — tokio `broadcast::channel(100_000)` + `RwLock<VecDeque>` history capped at 100 MB; `history_plus_stream()` returns historical buffer then live. ~46 use-sites. |

## 3. Pub/Sub Bus — Recommendation

VK's actual pub/sub demands:
1. Stream agent stdout/stderr/JSON-patch events to one or a few WebSocket subscribers per execution.
2. Survive subscriber reconnects (browser refresh) — currently solved by 100 MB in-memory history.
3. Optionally fan out across a cluster (when remote/cloud takes off).

**Options compared:**

| Option | Persistence | Multi-node | Latency | Operational cost | Verdict for VK |
| --- | --- | --- | --- | --- | --- |
| tokio broadcast (current) | RAM history only, lost on restart | No | µs | Zero | Keep for in-process; abstract behind trait |
| Redis Pub/Sub | None | Yes | sub-ms | Low | Skip — no replay |
| Redis Streams | Yes (RDB/AOF) | Yes | p99 ~0.8 ms, ~520k msg/s | Low | Good if Redis already deployed |
| NATS JetStream | Yes (file/mem) | Yes | p99 ~3 ms, ~750k msg/s | Single static binary; embeddable | **Best fit** |
| PostgreSQL LISTEN/NOTIFY | None (transient) | Yes (~1k listeners) | <10 ms | Zero (have PG already) | Skip — 8 KB payload cap kills agent log streaming |
| Kafka | Yes | Yes | Higher | Heavy (Zookeeper/KRaft, JVM) | Overkill |
| Centrifugo | Yes (with broker) | Yes | sub-ms | Self-host | Overlaps too much with our own WebSocket layer |
| Ably/Pusher | Yes | Managed | Variable | $1-2.5k/mo @ 10-25k connections | Cost-prohibitive vs self-host |

**Recommendation:** introduce a `trait MessageBus` with `publish(topic, msg)` / `subscribe(topic, from_offset)`. Provide two impls:
- `LocalBus` = current tokio broadcast + bounded history (for `vibe-kanban` single-binary CLI install).
- `JetStreamBus` = NATS JetStream with a 100 MB-per-subject retention (matches today's behavior) for cloud deployments. NATS is a single Go binary, can be embedded in-process via `nats-server` library, and gives us replay-by-sequence which is cleaner than VecDeque accounting. (See [NATS vs Redis comparison](https://dev.to/young_gao/pubsub-messaging-patterns-redis-nats-and-when-to-use-what-2el2), [Real-time event streaming](https://dev.to/young_gao/real-time-event-streaming-kafka-vs-redis-streams-vs-nats-in-2026-34o1).)

The Postgres `LISTEN/NOTIFY` 8 KB payload cap ([documented limit](https://www.stacksync.com/blog/beyond-listen-notify-postgres-request-reply-real-time-sync)) is fatal for agent-log fan-out: a single Claude tool-use JSON message frequently exceeds it.

## 4. Backend Language — Rust vs TS Decision Matrix

| Dimension | Rust (current) | Bun + Hono | Node + Fastify |
| --- | --- | --- | --- |
| WebSocket throughput | Best (tokio + axum) | ~7× Node `ws` in chatroom benchmarks; 1.2M concurrent vs Node's 680k ([Lemire benchmark](https://lemire.me/blog/2023/11/25/a-simple-websocket-benchmark-in-javascript-node-js-versus-bun/), [tech-insider](https://tech-insider.org/bun-vs-nodejs-2026/)) | Adequate; Fastify ~2.3× Express |
| Subprocess streaming | Excellent (`tokio::process`, low overhead, cancel-safe) | `Bun.spawn` is fast but less battle-tested for backpressure | `child_process` works, more boilerplate |
| Memory under N=50 long-lived agent processes | Lowest by a wide margin | Higher than Node in some benchmarks ([Bun Issue #27664](https://github.com/oven-sh/bun/issues/27664)) | Higher again |
| Type safety wire | `ts-rs` (codegen) | tRPC (inference) | tRPC |
| Build/dev loop | `cargo check` ~3-15 s incremental | <1 s | <1 s |
| Stability for long-running processes | Production-proven | Bun has 4.8k open issues, breaking changes in minor releases ([byteiota guide](https://byteiota.com/bun-runtime-production-guide-2026-speed-vs-stability/)) | Most mature |
| Hiring/contribution friction | Higher | Lower | Lowest |
| Ecosystem fit (sqlx, axum, git2, tokio) | Excellent | Would need rewrite | Would need rewrite |
| Rewrite cost | 0 | ~6-12 person-months | ~6-12 person-months |

**Honest assessment:** for VK's real workload, the bottleneck is database queries and external subprocesses, not runtime overhead. In DB-bound apps, Bun and Node are within 1-3% throughput ([strapi benchmarks](https://strapi.io/blog/bun-vs-nodejs-performance-comparison-guide)). The user's instinct is right that the *raw perf* delta doesn't justify Rust on its own.

**But:** rewriting is what gets us nothing. The Rust code we have is already written, tested, and shipping. The complexity tax is one-time (already paid). The argument for TS rewrite would need to be hiring/community-driven, not performance-driven — and even that is weakened by Bun's 4.8k open issues and breaking-change history.

**Verdict:** keep Rust. If a *new greenfield* component (e.g., a new microservice for cloud) is greenlit, evaluate Bun/Hono on its own merits there. Don't port what works.

## 5. Type Bridge — If Rust Stays

| Tool | Pros | Cons |
| --- | --- | --- |
| `ts-rs` (current) | Boring, derive-only, zero runtime | One-shot codegen, manual run, no validation parity with Zod |
| `specta` | Better generics, namespace export, multi-file output, active 2025 dev ([specta releases](https://github.com/specta-rs/specta/releases)) | Migration touches every type; less mature OpenAPI side |
| `rspc` | tRPC-style typed routes, no schema duplication ([rspc.dev](https://www.rspc.dev/)) | Forces RPC-style API design, transport coupling |
| OpenAPI + generator | Standard, language-agnostic | Ceremony; codegen output is verbose; loses Rust idioms |
| Quicktype | Cross-language, JSON-first | Designed for JSON samples, not Rust types |

**Recommendation:** stay with `ts-rs`. The 443-line generator is mechanical; the user already accepted "tolerable cost." `specta` is interesting but pays off only if we also adopt `rspc`. That is a strategic API rewrite, not a type-bridge swap. Defer.

## 6. Frontend State Persistence

VK currently maintains a custom `useScratch` that branches on `useAppRuntime()` to choose between WebSocket-streamed server scratch (local) and localStorage (remote). This dual-runtime pattern is the root of VIB-30/42-class bugs: drafts get out of sync between the two storage layers, deletions race with writes.

**Recommendation:** unify on **Zustand + `persist` middleware** with a runtime-pluggable `Storage` adapter:
- Local runtime: storage adapter writes through to server scratch over the existing WebSocket (debounced).
- Remote runtime: storage adapter is just `localStorage` (or `idb-keyval` for >5 MB drafts).

This keeps the call-site flat (`useDraft('issue-composer-42')`) and centralizes the dual-runtime branching in one place. Zustand's `persist` has built-in versioning, migration, and partialize ([reactlibraries comparison](https://www.reactlibraries.com/blog/zustand-vs-jotai-vs-valtio-performance-guide-2025)), all of which we currently hand-roll.

Jotai's `atomWithStorage` is also viable but doesn't materially differ from Zustand for this use; staying with one store library is simpler.

For server state (existing tanstack/react-query, electric-db), no change.

## 7. Tauri — Keep or Drop

**What VK uses Tauri for** (from `crates/tauri-app/`):
1. Native notifications with click-through deep-link (custom per-OS impl in 3 files).
2. System clipboard read (`arboard`).
3. Auto-updater (minisign-signed).
4. Splash window + dev URL bootstrap.
5. App bundling (msi/dmg/deb).

**PWA equivalents in 2025:**
1. Web Push API + Notifications API (click handlers via `notificationclick` service worker event) — gets us 90% of native notifications.
2. `navigator.clipboard.readText()` — works in installed PWAs.
3. Service worker `update`-on-fetch + version manifest — simpler than minisign.
4. Web App Manifest install prompt.
5. PWA install via Chrome/Edge/Safari add-to-home — no bundler needed.

The File System Access API ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API)) covers the 80% case of "let user pick a folder." VK already runs a local backend on a port, so it has *server-side* filesystem access regardless of frontend wrapper.

**What we lose by dropping Tauri:**
- True system tray (PWA can't).
- Auto-launch on boot (PWA can't on macOS/Linux easily).
- Single-click install for non-technical users (npx is the alternative; arguably worse UX, arguably better for the actual VK target audience of developers).

**Verdict:** **drop Tauri.** Ship VK as `npx vibe-kanban` (already exists via `npx-cli/`) + an installable PWA at the served URL. This deletes:
- `crates/tauri-app/` entirely (all of `linux_notifications.rs`, `macos_notifications.rs`, `windows_notifications.rs`, `msi-template.wxs`, `splash/`, `gen/`).
- `scripts/build-tauri-msi.js`, `scripts/generate-tauri-update-json.js`, `scripts/generate-desktop-manifest.js`.
- The minisign updater signing flow.
- Three OS-specific CI matrix entries.

Rough estimate: ~3-5k LOC + meaningful CI minutes deleted.

If users push back on losing tray/auto-launch, a 200-line Rust shim (single window, no notifications, no updater — just spawn the backend and open the browser) recovers the "double-click an app" UX without re-introducing the Tauri build matrix.

## 8. Routing

TanStack Router is fine. It's already in use, it's typed, and the user calls the shell "trivial." Don't churn here. wouter is smaller but lacks the type-generated route tree we use (`routeTree.gen.ts`). React Router post-Remix-merge is a moving target. Keep TanStack Router.

## 9. Strategic Verdict

**KEEP-RUST-SHELL with surgical changes.** Specifically:

1. Introduce `trait MessageBus` and a NATS JetStream impl behind it; keep tokio broadcast as default.
2. Drop Tauri; ship as installable PWA + npx.
3. Unify draft persistence on Zustand `persist` with a runtime-aware storage adapter.
4. Keep `ts-rs`, keep TanStack Router, keep Vite/React/Tailwind.

This is the highest-leverage path: it deletes the most code (Tauri), fixes the most bug class (drafts), and only adds infra where the user explicitly wants it (cleaner pub/sub).

## 10. Migration Effort Estimate

| Change | Effort | Risk |
| --- | --- | --- |
| `MessageBus` trait + tokio impl extraction | 1-2 weeks | Low — pure refactor |
| NATS JetStream impl + cluster mode | 2-3 weeks | Medium — new infra dependency for cloud |
| Drop Tauri → PWA install + npx-only | 2-4 weeks | Medium — user-visible UX change; needs migration comms |
| Native-shim fallback (optional, tiny) | 1 week | Low |
| Zustand `persist` unified `useDraft<T>` | 2-3 weeks | Medium — touches every existing scratch hook; backwards-compat for in-flight drafts in localStorage |
| Routing/types/Vite shell | 0 | — |

**Total: ~8-13 weeks** of one engineer for the full set, parallelizable across two engineers to ~5-7 weeks.

## 11. Risks

- **NATS adds a new dep for cloud.** Mitigation: embed `nats-server` as a library in single-binary mode for self-host; only require external NATS for true cluster.
- **Dropping Tauri loses macOS notification click-handlers** that live in `macos_notifications.rs`. PWA Web Push works but click-to-deep-link routing needs to be re-tested per browser. Plan a 1-week QA pass.
- **Draft migration:** users with in-flight drafts in localStorage must be migrated when the schema changes. Use Zustand `persist` migration hooks; ship one release that reads-old-writes-new.
- **Bun temptation creep:** if a contributor proposes "let's also rewrite the server in Bun," refer back to §4 — the perf delta does not justify it for VK's DB- and subprocess-bound workload, and Bun's open-issue churn is a real risk for long-running processes (per [byteiota production guide](https://byteiota.com/bun-runtime-production-guide-2026-speed-vs-stability/)).
- **`ts-rs` divergence:** generator output drift is caught by `pnpm run generate-types:check` in CI today; keep that gate.

---

### Sources

- [NATS vs Redis pub/sub comparison](https://dev.to/young_gao/pubsub-messaging-patterns-redis-nats-and-when-to-use-what-2el2)
- [Real-time event streaming: Kafka vs Redis vs NATS 2026](https://dev.to/young_gao/real-time-event-streaming-kafka-vs-redis-streams-vs-nats-in-2026-34o1)
- [PostgreSQL LISTEN/NOTIFY 8000-byte limit](https://www.stacksync.com/blog/beyond-listen-notify-postgres-request-reply-real-time-sync)
- [Scaling Postgres LISTEN/NOTIFY](https://pgdog.dev/blog/scaling-postgres-listen-notify)
- [Bun WebSocket benchmark — Daniel Lemire](https://lemire.me/blog/2023/11/25/a-simple-websocket-benchmark-in-javascript-node-js-versus-bun/)
- [Bun vs Node 2026 — Tech Insider](https://tech-insider.org/bun-vs-nodejs-2026/)
- [Bun production stability concerns](https://byteiota.com/bun-runtime-production-guide-2026-speed-vs-stability/)
- [Bun open issues thread #27664](https://github.com/oven-sh/bun/issues/27664)
- [specta on GitHub](https://github.com/specta-rs/specta)
- [rspc — typesafe Rust backends](https://www.rspc.dev/)
- [TanStack Router comparison](https://tanstack.com/router/latest/docs/framework/react/comparison)
- [Hono vs Fastify vs Express benchmarks](https://medium.com/@sohail_saifii/i-built-the-same-backend-in-hono-fastify-and-express-the-benchmarks-were-shocking-8b23d606e0e4)
- [Tauri 2.0 stable release](https://v2.tauri.app/blog/tauri-20/)
- [PWA File System Access API — MDN](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API)
- [Zustand vs Jotai vs Valtio performance 2025](https://www.reactlibraries.com/blog/zustand-vs-jotai-vs-valtio-performance-guide-2025)
- [Centrifugo vs Pusher comparison](https://ably.com/compare/centrifugo-vs-pusher)
