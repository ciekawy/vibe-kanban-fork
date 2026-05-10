# Group B — Persistence & Infra (VIB-145)

Research deliverables for sub-issue VIB-145 of epic VIB-143 (agent-shell
PoC). Three sub-areas covering storage, transport, and packaging.

**Lens applied throughout:** KISS / DRY / lightness / decoupling /
reasonable SOLID. Builds on VIB-52 area-c / area-e / area-f research; does
not duplicate.

---

## Documents

| Doc | Topic | One-line verdict |
|---|---|---|
| [B1 — Settings persistence](B1-settings-persistence.md) | Scope taxonomy, storage choice, schema versioning, sync strategy | **v0.1: a single JSON file on disk for prefs + per-CLI configs (no SQLite per the agent-shell README), localStorage only for per-device UI state, Zustand `persist` + zod for migrations. v0.2+: SQLite as a unified store landing alongside B2's `events` table.** |
| [B2 — Real-time data layer](B2-realtime-data-layer.md) | Transport, persistence, tracker integration | **Multiplexed SSE: SSE `event:` carries the transport topic, SSE `id:` carries a single global monotonic `event_id` from an append-only `events.log` journal, SSE `data:` carries the AG-UI envelope. In-memory pub/sub + journal + per-session JSONL transcripts for v0.1. Postgres + (optional) Supabase Realtime *Broadcast* for v0.2+ shared deployments — NOT ElectricSQL or NATS.** Includes channel topology Mermaid. |
| [B3 — Cross-platform packaging](B3-cross-platform-packaging.md) | Browser vs PWA vs Capacitor vs Tauri vs hybrid | **PWA-first single codebase. v0.1 = browser tab. v0.2 = installable PWA via `vite-plugin-pwa`. Defer Capacitor/Tauri to v0.3+ when demand is proven.** Includes packaging-coverage and shared-UI-strategy Mermaid diagrams.

---

## Cross-cutting findings

1. **agent-shell can ship in days, not weeks** by deliberately staying
   inside the SSE-only / single-process / in-memory-pub-sub envelope until
   real scaling pressure appears. VK-proper's stack (ElectricSQL, NATS,
   Better Auth, RLS, txid handshake, 16 shape definitions) solves problems
   agent-shell does not have yet.
2. **The lightest-possible v0.1 stack pre-figures a clean v0.2 upgrade
   path.** Concrete forward-compat hooks worth landing in v0.1:
   - Stable string `cli_id`s for per-CLI config (B1).
   - `schemaVersion` field on the JSON config blob (B1).
   - One `/events` SSE endpoint with topic-discriminated channels +
     a single global monotonic `event_id` written to an append-only
     `events.log` journal (B2). SQLite `events` table at v0.2 reuses
     the same `(id, topic, payload)` shape.
   - A `@agent-shell/web-core` package boundary that desktop and mobile
     shells can both consume (B3).
3. **Mobile is a topology decision, not a packaging decision.** Mobile
   clients cannot spawn a CLI; they must talk to a remote backend over SSE.
   Once you accept that, PWA-on-iOS covers the use case — Capacitor /
   Tauri-mobile / app-store pipelines are unjustified at PoC scale.

---

## Acceptance criteria — VIB-145 (content)

- [x] **B1** covers scope / storage / schema / sync — all 4 dimensions.
- [x] **B2** explicitly answers "multiplexed SSE vs polling vs ElectricSQL"
      + Postgres/Supabase recommendation.
- [x] **B3** covers Capacitor / Ionic / PWA + desktop strategy.
- [x] All docs reference existing VIB-52 area-* docs as inputs.
- [x] **INDEX.md** present (this file).
- [x] Mermaid diagrams: B2 channel topology, B3 packaging matrix +
      shared-UI strategy.

> Workflow artifacts (PR, callback, status updates) are tracked in the
> linked tracker issue, not in this durable artifact.

---

## Inputs / sources

- VK Area C — `docs/research/area-c-runtime-environment.md`
- VK Area E — `docs/research/area-e-multi-user-platform.md`
- VK Area F — `docs/research/area-f-application-shell.md`
- VK remote crate — `crates/remote/AGENTS.md`
- agent-shell scaffold — `experiments/agent-shell/README.md`
- Chat rendering layer spike — `docs/research/chat-rendering-layer-spike.md`
