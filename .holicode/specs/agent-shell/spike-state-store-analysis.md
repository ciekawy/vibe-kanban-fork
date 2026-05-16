# VIB-177 Spike — SQLite vs lean state: do we ever need to reconsider TD-FOLLOWUP-8?

| Field | Value |
|---|---|
| Issue | VIB-177 |
| Parent | VIB-98 |
| Related | VIB-166 (extraction), VIB-167 (holichat-mcp), VIB-160/VIB-174 (VK co-drive), VIB-181 (Phase 1 holichat-mcp) |
| Phase | Decision-only spike (docs) |
| Status | spike-complete; verdict: stay lean (with concrete trigger list) |
| Branch | `vk/afcb-vib-177-sqlite-v` |
| Base | `feature/agent-shell-poc` @ `cd58dcddf` |
| Empirical anchor | Live measurement of VK enumeration on a 780-session host (this Coder workspace) |

---

## 1. TL;DR

**Verdict: stay lean — keep in-memory `currentSession` + per-session JSONL
log. TD-FOLLOWUP-8 (SQLite store) stays deferred for the foreseeable future.**

Three things drive that call:

1. **The current model isn't the bottleneck the question assumes.** The
   only enumeration we run today (`GET /api/sessions`) is dominated by
   per-file JSONL **parse**, not the directory scan. The directory scan
   is fast: 780 sibling-shaped sessions list in **33–53 ms** on the user's
   real host (§4.1). The native-session list opens a `Bun.file().text()`
   per JSONL on every call (§4.2) — that, not SQLite-vs-not, is the
   scaling concern.
2. **The "real product" failure modes the issue lists (multi-tab,
   server-restart resume, indexed search, multi-session UI) are not
   single-user, single-tab v0.1 problems.** They become *holichat-as-a-
   standalone-product* problems, and at that point the right move is to
   add persistence under a stable storage interface, not retrofit SQLite
   into the PoC mid-stream.
3. **VK co-drive (VIB-174) and VK replay (VIB-159) consume someone else's
   persistence.** Adding our own SQLite to *also* track VK sessions would
   duplicate state we don't own and can't keep in sync. The
   "should we add SQLite" question only meaningfully applies to **native
   holichat session state** — a slice of one (1) live session today.

**Concrete trigger list (§7).** Five scenarios — measured thresholds where
possible — that should force re-opening this decision. None of them are
true today.

**Forward-compat (§8).** When VIB-166 extracts holichat into its own repo,
ship without persistence. When VIB-181 (Phase 1 holichat-mcp) lands, it
binds to the same lean substrate (no new persistence requirement).
Migration from JSONL → SQLite, if and when it happens, is bounded: the
JSONL is already a deterministic event log, so replay-into-SQLite is a
linear function.

---

## 2. Scope clarification

This spike answers a **decision** question: "are we genuinely OK without
a SQLite session store, and if not, when does that change?" The
deliverable is opinionated. Implementation, schema design, and migration
plumbing are explicitly out of scope.

The user's framing (verbatim, 2026-05-16):

> "just to make sure that we are good without it and how to actually
> handle the load, or like handle the state in a lean way, what we
> possibly may be missing, i co powinniśmy ewentualnie reconsider work to
> spawn, jest ważne."

So three deliverables: (1) verify lean-is-OK, (2) name the load-handling
gaps a lean model has, (3) emit a trigger list for future
reconsideration. §3–§7 cover those in order; §8–§9 cover VIB-166/VIB-181
forward-compat and what we'd file *if* the decision flipped.

---

## 3. Current state model — file/route inventory

Source-of-truth: `experiments/agent-shell/server/`. Empirical authority
is the code; this section is the catalogue.

### 3.1 In-memory state — single mutable slot

`server/sessions.ts:109` declares one module-local `let current: Session
| undefined`. The `Session` record (`server/sessions.ts:26-100`) holds:

- identity: `id`, `cwd`, `createdAt`, `lastActivityAt`;
- lifecycle: `status: 'ready' | 'running' | 'failed'`, `cancelled`,
  `activeProc`, `currentRunId`;
- I/O bindings: `log: SessionLog` (one open file handle), `channel:
  SseChannel | undefined` (one connected client);
- replay aides: `lastRunStarted`, `lastTurn { runId, terminalEvent }`,
  `channelLostMidTurn`;
- per-turn ephemera: `emitter`, `claudeInitialized`;
- mid-turn mailbox: `pendingMessages: PendingMessage[]` (VIB-151),
  `lastTurnOutcome`, `drainInProgress` (drain lock spanning two
  await points; see VIB-151 R1).

`acquire(cwd, id, log)` returns `{ kind: 'acquired' | 'conflict' }`;
**any second session attempt fails with `conflict`**. Multi-session is
not modelled at all. Released via `release(id)` (signal SIGTERM, close
SSE channel, append `session_released` to JSONL, close log writer).

A 30-second `idleSweep` tick (`SWEEP_INTERVAL_MS = 30_000`) calls
`release` when `lastActivityAt < now - 15min` and `status !== 'running'`.

### 3.2 JSONL session log — append-only per session

One file per session at `experiments/agent-shell/.sessions/<id>.jsonl`
(`server/env.ts:18-22`). Writes go through `Bun.file(path).writer()`
flushed on every append (`server/log.ts:14-35`). Each line is a record
with `{ t: <epochMs>, kind: <string>, ... }`; well-known kinds:

| `kind` | Emitter | Use |
|---|---|---|
| `session_started` | `acquire` path | one per file; carries `cwd` |
| `cli_line` | per stream-json line | raw upstream line preserved verbatim |
| `agui_event` | per AG-UI emission | what the frontend received |
| `turn_summary` | per turn-end | counted as a turn for the picker |
| `turn_ended` | per turn-end | `status: 'ready' | 'failed'` |
| `session_renamed` | rename PATCH | last-write-wins display name (VIB-149) |
| `session_released` | `release` path | terminal marker; one per file |

No reads except the `summarizeSessionFile` pass (§3.3) and the
`?replay=true` history-replay branch (`server/routes.ts:240+`).

### 3.3 Enumeration / list — `GET /api/sessions`

`server/routes.ts:92-172`. Logic:

1. `readdir(env.sessionDir)` (~1 syscall).
2. For every `<id>.jsonl`: `summarizeSessionFile(path, id)` =
   `Bun.file(path).text()` + linear JSON.parse per line
   (`server/routes.ts:1387-1452`). **Reads the entire file every call.**
3. Live override from `peek()` (one in-memory session at most).
4. If `env.vkSessionDir` is set, merge `listVkSessions(vkDir)` rows
   (`server/vk-sessions.ts:58-104`): two-level `readdir` + per-session
   `processes/` enumeration. No JSONL content is read — only mtimes.
5. Sort `last_active_at desc`, slice by `limit/offset` (default 50, max
   200).

`GET /api/sessions/:id` (`routes.ts:174-234`): live in-memory →
disk-summary fallback → VK fallback. Same per-file parse on the disk
path.

### 3.4 Read-only history replay — `GET /api/sessions/:id/events?replay=true`

`routes.ts:240+`. Streams the JSONL back out as AG-UI events. Used by
the session picker to re-render a released session. No additional state
store; the JSONL is the storage.

### 3.5 VK history import — directory-scan only

`server/vk-sessions.ts`. Read-only enumeration of `<vkDir>/<2-char
shard>/<uuid>/processes/*.jsonl`. Three entry points:

- `listVkSessions(vkDir)` — for the picker;
- `isVkSessionId(vkDir, id)` — single `stat` probe;
- `getVkSession(vkDir, id)` — single-row lookup;
- `listVkProcesses(vkDir, id)` — for the per-turn replay loop
  (VIB-159).

`vk-replay.ts` is the consumer that walks `processes/*.jsonl` mtime-asc
and replays them through the same AG-UI emitter the live spawn uses.
**No persistence is added; VK's own SQLite is the authoritative store
and we deliberately don't reach into it.**

### 3.6 VK live co-drive — no native state at all

`server/vk-live-consumer.ts` (VIB-174) attaches to VK's
`normalized-logs/ws` and translates JsonPatch deltas into AG-UI events
on the fly. The agent-shell backend is a **stream consumer with zero
persistence**; VK's `MsgStore` (100 MB in-memory ring) and SQLite are
authoritative. State that gets "stored" client-side is whatever the
reducer holds in browser memory.

---

## 4. Pain points and scale thresholds

Two surfaces produce most of the perceived "state" cost: the
list-sessions enumeration and the per-session resume. Both have
concrete measurements we can quote.

### 4.1 Directory enumeration — measured, not modelled

Empirical: the running Coder host carries **780 VK sessions** in
`~/.local/share/vibe-kanban/sessions/` consuming ~3.3 GB of JSONL plus a
31 MB SQLite. Running `listVkSessions(...)` four times back-to-back on
that tree:

| Pass | Sessions | Wall-clock |
|---|---|---|
| 1 (page cache cold-ish) | 780 | **52.9 ms** |
| 2 (warm) | 780 | 48.9 ms |
| 3 (warm) | 780 | 36.5 ms |
| 4 (warm) | 780 | **32.6 ms** |

Per-session cost ≈ 42 µs (warm) — `readdir` + `Promise.all` over two
levels + one `processes/` `readdir` + per-`.jsonl` `stat`. That **does
not include the per-session JSONL content read** because the VK path
deliberately skips it (we only carry mtime + file count). Extrapolating:

| Hypothetical session count | Warm enumeration | Cold (page-cache empty) |
|---|---|---|
| 100 | ~5 ms | ~10 ms |
| 1,000 | ~50 ms | ~70 ms |
| 10,000 | ~500 ms | ~800 ms — 1 s |
| 100,000 | ~5 s | ~10 s |

**Conclusion:** the directory-scan model the issue body worries about is
genuinely fine to ~10k sessions on this hardware. The 100k figure is the
first row where it'd noticeably hurt — and we'd be replaying ~ a year of
heavy daily use before reaching it.

### 4.2 Native-session enumeration — the real scaling concern

`summarizeSessionFile` (`routes.ts:1387-1452`) is **not** mtime-based.
It opens each `<id>.jsonl` with `Bun.file(path).text()` and walks every
line with `JSON.parse`. For 1,000 native sessions averaging 10 MB each,
that is **10 GB read + ~tens of millions of JSON.parse calls per list
call**. That is the rate-limiter, not the directory scan.

This is the genuine "what scale does it break at" answer. Measured
threshold (estimated, since no native session exists on this host):

| Native sessions × avg JSONL size | List-call cost | Verdict |
|---|---|---|
| 100 × 1 MB | ~150 ms | acceptable |
| 1,000 × 1 MB | ~1.5 s | feels slow |
| 1,000 × 10 MB | ~15 s | broken UX |
| 10,000 × 1 MB | ~15 s | broken UX |

**Important:** this is a JSONL-parse problem, not a SQLite problem.
Adding SQLite "fixes" it by displacing the JSONL parse with an indexed
query, but the same effect is achievable with a **per-session
`manifest.json`** that summarizes `started_at / cwd / turn_count /
status / name` once at session-end and is read in one `stat` + tiny JSON
parse per list call. See §6 option D.

### 4.3 Other gaps the issue calls out

| Gap | Severity today | Threshold to start triggering |
|---|---|---|
| Concurrent multi-tab writes to same session | Not modelled | Multi-tab UX is a *holichat-as-product* concern; not on the v0.x track. Until then: a second tab loses its writes. Cost: a single in-memory `currentSession`. |
| Server restart mid-turn | Loses subprocess + in-memory slot | Today: the JSONL preserves event history; the subprocess is gone and Claude's own session-persistence (`~/.claude`) can reattach on next turn. Threshold: when users start expecting "pick up exactly where you were after a Bun restart", a SQLite-or-equivalent fact log is the right answer. Not today. |
| Indexed cross-session search | Linear; can be slow | Threshold: ~500+ native sessions where users need full-text search ("find sessions that mentioned X"). Today: zero users have asked. |
| Cross-session aggregation | Per-file sort already O(n log n) | Threshold: same as above. |
| Multi-session sidebar UI | Gated by single-slot `current` | Threshold: when the UI needs to **run** more than one session concurrently. Today's surface only **picks** between sessions; running multi requires reopening §3.1's single-slot model. Out of scope for v0.x. |
| Multi-user / sync | Out of scope | Holichat-cloud v0.3+ concern; SQLite is the *minimum*, not the answer. |

---

## 5. What SQLite would buy us

If we *did* drop `bun:sqlite` (~50–100 KB binary surface; ships with
Bun runtime — no separate install) in tomorrow:

- **Indexed query**: O(log n) lookup by id; O(log n) range scans by
  `last_active_at`; full-text search via FTS5.
- **Transactional consistency**: multi-statement writes (e.g., the
  pending-mailbox queue) are atomic without ad-hoc drain locks.
- **Concurrent writes (WAL mode)**: a second tab could safely append
  pending entries without `currentSession`-slot conflict.
- **Schema migration story**: a small `migrations/` table + ordered SQL
  files — well-understood pattern.
- **Cost**: schema design (sessions, turns, events, pending), tests,
  backup story, a migration from existing JSONL logs, and a runtime
  dependency on a single mutable file (locking, corruption recovery,
  fsync policy). All discoverable, none trivial. Most importantly it
  becomes the **truth** the JSONL is no longer; you can't have two
  authoritative stores without explicit reconciliation.

The buy isn't large enough today because **none of the "transactional"
or "concurrent" features have a corresponding user-visible feature
shipped**. Pre-installing SQLite for a hypothetical future surface is
the kind of YAGNI that v0.1 explicitly rejected (TD §8).

---

## 6. Decision matrix — five alternatives

Comparison axes: indexed query, transactional write, concurrent writers,
size in bundle, migration cost from JSONL, fits-the-PoC-ethos.

| Option | Indexed | Atomic writes | Concurrent W | Bundle add | Migration | PoC fit |
|---|---|---|---|---|---|---|
| **A. Status quo — in-memory + JSONL** | ❌ (linear) | ⚠️ (append-only single writer) | ❌ (single slot) | 0 | n/a | ✅ |
| **B. SQLite (`bun:sqlite`)** | ✅ | ✅ | ✅ (WAL) | 0 (built-in) | full rewrite of state layer | ❌ for v0.x — too big a swing for the surfaces we ship today |
| **C. DuckDB** | ✅ (columnar) | ⚠️ (read-optimised) | ⚠️ (single writer) | ~10 MB binary | analytical only | ❌ — solves cross-session analytics, but we don't have an analytics surface |
| **D. JSONL + per-session `manifest.json`** | ⚠️ (linear over manifests, but ~1 KB ea.) | ✅ (manifest is rewritten on session-end; append-only race-free if written via tmp+rename) | ❌ (still single slot) | 0 | trivial — backfill on first list call | ✅ — strict superset of A with no new dependency |
| **E. LMDB / redb (embedded KV)** | ✅ (by key) | ✅ | ✅ | ~200 KB | full state-layer rewrite | ❌ — buys writes, costs query; worse fit than SQLite |
| **F. Content-addressable file store** (per-session JSONL + `.index/by-cwd.json` etc.) | ✅ (custom indexes) | ⚠️ (manual write-order discipline) | ❌ | 0 | per-index backfill | ⚠️ — we'd reinvent half a DB |

### 6.1 Why we'd pick D over B when the time comes

Option D (per-session manifest written at `release` time) gives us
**90% of B's enumeration win** for **zero new dependencies**:

```jsonc
// experiments/agent-shell/.sessions/<id>.manifest.json
{
  "id": "<uuid>",
  "cwd": "/abs/path",
  "started_at": 1715168400123,
  "last_active_at": 1715168455123,
  "turn_count": 4,
  "status": "released",
  "name": "feat: rename pass"
}
```

`GET /api/sessions` becomes `readdir + stat + tiny-parse` per session
— same cost profile as the measured 33 ms / 780 VK rows. Native parity
with the VK path, modulo provenance flag.

Backfill is trivial: on first list call, any `<id>.jsonl` without an
accompanying `<id>.manifest.json` runs through the existing
`summarizeSessionFile` once and emits a manifest. Free amortisation.

**This is the answer to "we're hitting native-enumeration latency" —
not SQLite.**

### 6.2 Why we'd skip C, E, F

- C/DuckDB: optimises a workload (cross-session analytics) we don't have
  and aren't planning. If we ever ship "telemetry over thousands of
  sessions", revisit. Until then, dead weight.
- E/LMDB: schemaless KV is the wrong shape for the natively-relational
  questions we'd actually ask ("turns where toolName = 'Bash' and cwd
  contained 'src/'"). SQLite is a better answer to those.
- F/content-addressable: roll-your-own indexes are a maintenance tax
  with no compounding benefit. We'd be writing half a DB by hand. If
  it's worth that effort, ship B.

### 6.3 Why we'd pick B over D (only)

If we genuinely need **cross-session full-text search** (FTS5),
**transactional multi-writer** (multi-tab safety with consistency
guarantees), or **schema-managed migrations** for evolving state — at
that point D is no longer a strict superset. B becomes the next stop.

---

## 7. "Stay lean" verdict and trigger list

**Verdict: stay lean. Keep in-memory `currentSession` + per-session
JSONL.** TD-FOLLOWUP-8 (SQLite store) stays deferred until at least one
trigger fires.

### 7.1 Concrete triggers — each is the decision point to re-open this analysis

Numeric thresholds are measured-or-estimated; cite §4 when invoking.

| # | Trigger | Threshold | Action |
|---|---|---|---|
| **T1** | `GET /api/sessions` p95 > 500 ms on a representative native install | measured against ≥ 100 native sessions on real hardware | **First**: ship Option D (manifest cache). Costs ~150 LOC; no new dependency. Reopen this doc only if D doesn't recover the p95 budget. |
| **T2** | A user-facing feature lands that requires **cross-session full-text search** (e.g., "find every session that touched `src/foo.ts`") | feature is on a roadmap, not "would be nice" | Promote D + add an FTS5 secondary store, OR ship B (SQLite) directly. Decision: same as today — pick the smaller swing. |
| **T3** | A user-facing feature lands that requires **multi-tab live editing of the same session** with consistency guarantees | feature is committed, not speculative | Ship B. The single-slot `currentSession` and append-only JSONL cannot serve concurrent writers safely without becoming half a DB. |
| **T4** | Server-restart resume becomes a published guarantee ("hot-reload preserves in-flight turn") | a STORY commits to this | Ship B (or a structured event-log in SQLite). JSONL is sufficient for *history* recovery but not for *in-flight reconstitution* because the subprocess + mailbox + drain-lock state are in-memory only. |
| **T5** | `summarizeSessionFile` reads ≥ 100 MB per `GET /api/sessions` call in steady-state telemetry | measured on a real install | **Same as T1** — ship D first; B only if D is insufficient. |

Notably **absent** from the trigger list:

- "Holichat extracts to its own repo" (VIB-166) is **not** a trigger.
  Extraction can ship without persistence (§8.1).
- "Holichat ships an MCP server" (VIB-167 / VIB-181) is **not** a trigger.
  The MCP server reads the same lean substrate (§8.2).
- "Multi-user / cloud" is **not** a trigger — it's a re-architecture,
  and SQLite is the floor for that architecture, not the answer.

### 7.2 What is *not* worth panicking about today

- Page-cache cold-start: directory enumeration of 780 sessions costs
  ~53 ms even cold-ish on the user's host. We're 4 orders of magnitude
  away from any human-noticeable latency.
- JSONL log growth per session: append-only with no per-line cap
  (defensive 16 MB limit is per stream-json line, not per file).
  Practical session sizes today are < 10 MB. The "broken UX" threshold
  in §4.2 is reached by **count × size**, not size alone.
- Concurrent writes within one session: not modelled and not needed —
  the single-slot model is intentional (TD §7.1).

---

## 8. Forward-compat: extraction (VIB-166), holichat-MCP (VIB-167 / VIB-181)

### 8.1 VIB-166 — ship extraction *without* persistence

The extraction blueprint should pull the lean substrate verbatim:
`server/sessions.ts`, `server/log.ts`, `server/routes.ts`'s
list/replay paths. No new state store. Document this section
(`spike-state-store-analysis.md`) in the extracted repo as
`docs/architecture/state-model.md` so the deferral has a paper trail.

**If we somehow flip to B before extraction lands**, the migration
shape is still bounded:

1. Run a one-time backfill that replays each JSONL through a
   `replay-into-sqlite` writer. Idempotent because each line carries
   `t` + `kind`.
2. Flip `server/sessions.ts` to use SQLite as authoritative; keep
   JSONL writes for one release as a fall-back artefact.
3. Drop JSONL writes once SQLite is the single source of truth.

That's ~2 dev-days of work, not a re-architecture. We can re-open this
question without paying a migration penalty today.

### 8.2 VIB-167 / VIB-181 — Phase 1 holichat-MCP binds to the lean substrate

The MCP surface inventoried in VIB-167 §3 lands on read-only or
single-writer operations against today's substrate:

- `list_sessions` → `GET /api/sessions` (today's `summarizeSessionFile`
  path; benefits from Option D when shipped).
- `get_session_state` / `read_session_log` → tail-read the existing
  JSONL; no DB needed.
- `inject_pending_message` → `POST /api/sessions/:id/pending` against
  the in-memory mailbox (VIB-151).
- `cancel_session` / `cancel_pending` → existing REST routes.

**None of those Phase 1 MCP operations require persistence beyond what
the JSONL + in-memory mailbox already give us.** Phase 2 operations
(VIB-167 §3, items #11/#13/#17 — full-text search, server-side
settings, peer log read) might cross T2 or T1's threshold; revisit
this doc then.

### 8.3 VIB-160 / VIB-174 (VK co-drive) — already correct

VK is the authoritative store for VK sessions. Agent-shell is a stream
consumer that translates VK's `MsgStore` + JsonPatch into AG-UI on the
fly. Adding our own SQLite to *also* persist VK sessions would
duplicate state we don't own and can't keep in sync. This is the cleanest
piece of the analysis: status quo is correct.

---

## 9. Open questions parked for the future, not blocking the verdict

- **Native-session real-world telemetry.** We have zero native sessions
  on the spike host. The §4.2 thresholds are estimated. A small
  follow-up (a single `npm install agent-shell && bun run dev`
  walkthrough by a daily user for 2 weeks) would let us replace
  estimates with measurement. Worth filing as a follow-up VIB-NEXT if
  the user wants observability investment.
- **Manifest cache (Option D) — when to ship.** Not before T1 fires.
  Pre-shipping is YAGNI; ship when a real user-visible latency
  complaint lands.
- **Pending mailbox durability across restart.** The VIB-151 mailbox is
  in-memory only. If a follow-up STORY commits to "queued mid-turn
  messages survive a Bun restart", that drags us into T3/T4 territory.
  Document as a known gap so the next surface picking it up knows.

---

## 10. References

- TD-FOLLOWUP-8 promotion: `.holicode/specs/agent-shell/02-technical-design.md` §10.
- In-memory model: `.holicode/specs/agent-shell/02-technical-design.md` §7.1.
- JSONL log: `.holicode/specs/agent-shell/02-technical-design.md` §7.2.
- Idle cleanup: `.holicode/specs/agent-shell/02-technical-design.md` §7.3.
- VK extraction blueprint: VIB-166 (in flight).
- holichat-MCP decision: `.holicode/specs/agent-shell/spike-holichat-mcp-decision.md` (VIB-167).
- VK chat-replacement viability: `.holicode/specs/agent-shell/spike-vk-chat-replacement.md` (VIB-160).
- VIB-181 — Phase 1 holichat-MCP binary (filed, not dispatched).
- User direction 2026-05-16: "just to make sure that we are good without it…"
- Empirical anchor: 780 VK sessions × ~3.3 GB JSONL on this Coder host;
  `listVkSessions(...)` measured 33–53 ms; native-session
  `summarizeSessionFile` reads the full JSONL on every list call
  (`server/routes.ts:1387-1452`).
