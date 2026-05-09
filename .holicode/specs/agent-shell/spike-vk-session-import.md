# VIB-115 Spike — VK Session Import for agent-shell

| Field | Value |
|---|---|
| Issue | VIB-115 |
| Parent | VIB-98 |
| Phase | 1 — Discovery + Design (this doc) |
| Status | spike-complete; awaiting Phase 2 scope sign-off |
| Branch | `vk/4308-vib-115-spike-vk` |
| Base | `feature/agent-shell-poc` @ `a646395ce` |

---

## 1. TL;DR

VK persists session chat history in **two locations**, but only one of
them is currently part of the live persistence path on this branch:

1. **SQLite metadata** (live, authoritative) at
   `~/.local/share/vibe-kanban/db.v2.sqlite` — relational records for
   `sessions`, `workspaces`, `execution_processes`, `coding_agent_turns`,
   etc. The `execution_process_logs` table also exists here but is
   **legacy/backfill-only** on this branch (no live writer; see §2.4) —
   on a fresh install it stays empty.
2. **On-disk JSONL log files** (live, authoritative) at
   `~/.local/share/vibe-kanban/sessions/<2-char-prefix>/<session_uuid>/processes/<process_uuid>.jsonl`
   — append-only `LogMsg` envelopes; one envelope per line. **This is
   the only guaranteed live persistence source for chat content** —
   readers should not depend on `execution_process_logs` being populated.

The chat content of interest lives **inside the `Stdout` lines of those
JSONL files**: each line is the executor binary's raw stream-json output.
For Claude sessions this is the same stream-json shape that
`experiments/agent-shell/server/parser.ts` already consumes for live runs.
That makes the import path mechanical for Claude (re-feed the `Stdout`
payload through agent-shell's existing parser → AG-UI emitter → reducer)
and out-of-scope for non-Claude executors in v0.2.

Recommended Phase 2 scope: **Claude-only, read-only, ~1.5–2 days**, see §10.

---

## 2. VK Storage Layout

### 2.1 Asset directory resolution

`crates/utils/src/assets.rs` resolves the runtime asset directory via
[`directories::ProjectDirs::from("ai", "bloop", "vibe-kanban").data_dir()`](https://docs.rs/directories).
On Linux that's `~/.local/share/vibe-kanban/` (respects `XDG_DATA_HOME`);
macOS `~/Library/Application Support/ai.bloop.vibe-kanban/`; Windows
`%APPDATA%\bloop\vibe-kanban\data`.

In `cfg!(debug_assertions)` builds the asset dir is the in-repo
`dev_assets/` instead — relevant when developers run the dev server.

### 2.2 Files in the asset dir

Observed on the spike host:

```
~/.local/share/vibe-kanban/
├── config.json
├── credentials.json
├── db.v2.sqlite                 # SQLite DB (~23 MB on this host)
├── profiles.json
├── server_ed25519_signing_key
└── sessions/                    # ~2.5 GB on this host
    ├── 00/
    │   └── 00bba3d5-26a2-4dc4-912d-bd48ece0859d/
    │       └── processes/
    │           ├── 18558614-…-c905e.jsonl
    │           ├── 2afe9da2-…-c99369.jsonl
    │           └── …
    ├── 02/
    └── …
```

The two-character prefix is `uuid_prefix2(session_id)` per
`crates/utils/src/execution_logs.rs:resolve_process_logs_session_dir` — a
hex-prefix shard to keep dir entry counts bounded.

### 2.3 SQLite schema (post-2026-03 migrations)

Tables that matter for session import (others omitted). Recent
migrations to be aware of:

- `20251216142123_refactor_task_attempts_to_workspaces_sessions` —
  introduces `sessions` and renames `executor_sessions` → `coding_agent_turns`.
- `20251209000000_add_project_repositories` — moves
  `before_head_commit` / `after_head_commit` off `execution_processes`
  into a new `execution_process_repo_states` table.
- `20260123125956_add_agent_message_id` — adds
  `coding_agent_turns.agent_message_id`.
- `20260304153000_move_agent_working_dir_to_sessions` — moves
  `agent_working_dir` onto `sessions`.
- `20260314000000_add_name_to_sessions` — adds `sessions.name`.
- `20260317120000_cleanup_attachment_schema` — most recent on this
  branch as of the spike.

| Table | Purpose | Key columns |
|---|---|---|
| `projects` | git-repo registrations | `id`, `name` |
| `repos` | repo metadata (post-`20260107000000_move_scripts_to_repos`) | `id`, `git_repo_path`, `name` |
| `tasks` | unit of work | `id`, `project_id`, `title` |
| `workspaces` (was `task_attempts`) | a worktree-per-task | `id`, `task_id`, `worktree_path`, `branch` |
| **`sessions`** | one logical agent session per workspace | `id`, `workspace_id`, `executor`, `name`, `agent_working_dir`, `created_at`, `updated_at` |
| **`execution_processes`** | each process spawned for a session (setup, codingagent, devserver, cleanup) | `id`, `session_id`, `run_reason` (∈ `setupscript|codingagent|devserver|cleanupscript`), `executor_action` (JSON), `status` (∈ `running|completed|failed|killed`), `started_at`, `completed_at`, `dropped` |
| `execution_process_repo_states` | per-repo head-commit pairs for an execution process (post-`20251209000000`) | `id`, `execution_process_id`, `repo_id`, `before_head_commit`, `after_head_commit`, `merge_commit` |
| **`coding_agent_turns`** (was `executor_sessions`) | per-turn metadata for `codingagent` processes | `id`, `execution_process_id`, `agent_session_id` (Claude/etc.'s upstream session id), `prompt`, `summary`, `agent_message_id` (last upstream message id, for `--resume-session-at`), `seen` |
| `execution_process_logs` | **legacy/backfill** JSONL chunks (see §2.5) | `execution_id`, `logs` (TEXT, JSONL of `LogMsg`), `byte_size`, `inserted_at` |
| `workspace_repos` | many-to-many workspace ↔ repo linking | `workspace_id`, `repo_id` |

Important relationship for replay:

```
session ─< execution_processes (run_reason='codingagent')
          ─1< coding_agent_turns                ← prompt + summary + upstream session id (agent_session_id) + last message id (agent_message_id)
          ─< execution_process_logs (TEXT, multi-row append) ← ordered chunks; reconstruct by concatenating `logs` per `(execution_id) ORDER BY inserted_at ASC` (see `find_by_execution_id`).
          ─1  on-disk file: sessions/<prefix>/<session_id>/processes/<process_id>.jsonl
```

### 2.4 What's actually in `execution_process_logs.logs` and on-disk JSONL

Both carry the same per-line envelope shape. Each line is a serialized
`LogMsg` enum variant from `crates/utils/src/log_msg.rs`:

```rust
pub enum LogMsg {
    Stdout(String),         //  → {"Stdout":"..."}
    Stderr(String),         //  → {"Stderr":"..."}
    JsonPatch(json_patch::Patch), // → {"JsonPatch":[…]}
    SessionId(String),      //  → {"SessionId":"..."}
    MessageId(String),      //  → {"MessageId":"..."}
    Ready,                  //  → "Ready"
    Finished,               //  → "Finished"
}
```

**Persistence is by-variant, not "all LogMsg"** —
`crates/services/src/services/execution_process.rs:284-345`
(`spawn_stream_raw_logs_to_storage`) routes each `LogMsg` variant
deliberately:

| Variant | What happens |
|---|---|
| `Stdout(_)` / `Stderr(_)` | Serialized as a JSONL line and appended to disk via `ExecutionLogWriter`. |
| `SessionId(s)` | **Not** appended to JSONL; updates `coding_agent_turns.agent_session_id` directly. |
| `MessageId(s)` | **Not** appended to JSONL; updates `coding_agent_turns.agent_message_id` directly. |
| `JsonPatch(_)` / `Ready` | Skipped entirely (the loop continues). |
| `Finished` | Breaks the persistence loop — also not appended. |

**Note on `execution_process_logs`**: `ExecutionProcessLogs::append_log_line`
exists (`crates/db/src/models/execution_process_logs.rs:131`) but is
**not invoked** by the current live persistence path — only the legacy
backfill utility around `execution_process.rs:80-130` writes to it
(reconstructing on-disk files from rows that pre-date the on-disk-only
move). On a freshly-installed VK on this branch, the table is empty
(observed: 0 rows on the spike host). Phase 2 should treat the on-disk
JSONL as the **only** authoritative live source; the `execution_process_logs`
table is a best-effort legacy fallback for installs that haven't been
backfilled-and-cleared, not a guaranteed mirror.

**Net effect**: the on-disk JSONL files contain **only** `Stdout` and
`Stderr` envelopes. Empirical observation on the spike host matched
this — every sampled file had zero `JsonPatch`/`SessionId`/`MessageId`/
`Ready`/`Finished` lines.

**`Stdout` payloads are the canonical replay source** for chat content;
upstream Claude session/message identifiers must be sourced from
`coding_agent_turns.agent_session_id` and `agent_message_id`, not from
the JSONL.

Sample (Claude session) — each `Stdout` payload is a single stream-json
line from `claude --output-format=stream-json`:

```jsonc
{"Stdout": "{\"type\":\"assistant\",\"message\":{\"id\":\"msg_…\",\"content\":[{\"type\":\"text\",\"text\":\"…\"}]…}}\n"}
{"Stdout": "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"…\"}}…}\n"}
{"Stdout": "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"…\"}\n"}
```

Sample (Codex session) — JSON-RPC-shaped, **not** Anthropic stream-json:

```jsonc
{"Stdout": "{\"id\":3,\"result\":{\"thread\":{\"id\":\"019dfd54-…\",\"path\":\"/home/coder/.codex/sessions/…\",\"cwd\":\"…\"…}…}\n"}
{"Stdout": "{\"method\":\"thread/started\",\"params\":{…}}\n"}
```

Codex even points at its own rollout file (`~/.codex/sessions/yyyy/mm/dd/rollout-…jsonl`) —
i.e., codex has a separate canonical store outside VK. Out of scope here.

### 2.5 What does VK use for live UI?

The live UI does **not** replay from disk. The runtime path is:

1. Executor binary streams stdout → `MsgStore` (in-memory ring buffer).
2. Each line is wrapped as a `LogMsg` variant and routed by
   `spawn_stream_raw_logs_to_storage` (per the table above). Live
   subscribers (SSE/WS) receive every variant — including `JsonPatch` —
   while the persistence path only writes `Stdout`/`Stderr` to disk.
3. Executor-specific normalizers (e.g.,
   `crates/executors/src/executors/claude.rs`) parse stream-json and
   emit `LogMsg::JsonPatch(...)` events to live subscribers; those
   patches are applied client-side to a per-process state document
   that holds an array of `NormalizedEntry` items.

The takeaway: **patches are derived data**, not persisted at all on
this branch. Anything that wants to reconstruct a session **after the
process has exited** has two options:

- **Option A — Replay raw `Stdout` from the on-disk JSONL**: re-run the
  executor's stream-json through a parser. Mechanical for Claude
  (agent-shell already has the parser). Different per executor.
- **Option B — Replay via the VK normalizer**: read raw `Stdout` lines
  (from disk, or via the legacy `execution_process_logs` rows on
  installs that still have them), feed them through VK's executor-
  specific `normalize_logs.rs` to produce `NormalizedEntry[]`, then
  translate to AssistantPart. Cross-executor but requires either
  calling into VK Rust code or porting the normalizers to TypeScript.

For a **Claude-only v0.2** the simpler Option A reuses code we already
ship. For multi-executor scope, Option B is the durable choice; defer it.

---

## 3. Canonical Chat Representation in VK

There are **three** representations in play:

| Layer | Shape | Where |
|---|---|---|
| Wire (executor → VK) | Executor-specific (Claude stream-json, Codex JSON-RPC, Gemini …) | Process stdout |
| Persistence (live, authoritative) | `LogMsg::{Stdout,Stderr}` JSONL only — other variants are routed elsewhere or skipped (see §2.4) | On-disk file `sessions/<prefix>/<session_id>/processes/<process_id>.jsonl` |
| Persistence (legacy/backfill) | Same shape, multi-row append | `execution_process_logs.logs` — empty on fresh installs; populated only on installs that ran the historical backfill utility |
| Live UI normalized | `NormalizedEntry[]` (see `shared/types.ts:726`) | Computed in-memory from live `LogMsg::JsonPatch` events; never persisted |

`NormalizedEntry` is the union of all chat semantics VK knows about:

```ts
type NormalizedEntry = {
  timestamp: string | null,
  entry_type: NormalizedEntryType,
  content: string,
};

type NormalizedEntryType =
  | { type: 'user_message' }
  | { type: 'user_feedback'; denied_tool: string }
  | { type: 'assistant_message' }
  | { type: 'tool_use'; tool_name: string; action_type: ActionType; status: ToolStatus }
  | { type: 'system_message' }
  | { type: 'error_message'; error_type: NormalizedEntryError }
  | { type: 'thinking' }
  | { type: 'loading' }
  | { type: 'next_action'; failed: boolean; … }
  | ({ type: 'token_usage_info' } & TokenUsageInfo)
  | { type: 'user_answered_questions'; answers: AnsweredQuestion[] };
```

This shape is rich, but the import path doesn't need to materialize it
for the Claude-only scope — agent-shell's runtime types are simpler:

```ts
// experiments/agent-shell/web/runtime/types.ts:54-71
type AssistantPart =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool-call'; toolCallId: string; toolCallName: string; argsJson: string; result?: string };
```

For Claude sessions, the existing `parser.ts` + `agui.ts` already produce
exactly the AG-UI events that drive `AssistantPart[]`. So the import
mapping reduces to: take the JSONL `Stdout` payloads, hand them to
`parseStreamJsonLine`, hand the parsed lines to `emitAgUi`, ship the
events on SSE.

---

## 4. Field-by-Field Mapping (Claude path)

For each `execution_process` with `run_reason='codingagent'` and
`executor='CLAUDE_CODE'`, ordered by `started_at` (or `created_at`):

**Persisted JSONL contains only `Stdout` and `Stderr`** (per §2.4). The
mapping table below reflects that; upstream Claude session/message ids
come from the DB, not from the JSONL.

| Source | Target | Notes |
|---|---|---|
| `coding_agent_turns.prompt` (DB) | Synthesize a `user` message with this text | Inserted as a `UserMessage` in the agent-shell thread before the assistant's response for that turn. |
| `coding_agent_turns.agent_session_id` (DB) | Use as `threadId` (or expose for cross-tool resume reconciliation) | Identifies the upstream Claude session. |
| `coding_agent_turns.agent_message_id` (DB) | Pinned for potential resume-fork | Out of scope v0.2; surface as metadata only. |
| `LogMsg::Stdout(line)` whose JSON has `type: "assistant"` | `parser.ts → ParsedLine{type:'assistant'}` → `agui.ts` emits `TextMessageStart/Content/End`, `Custom{name:"thinking"}`, `ToolCallStart/Args/End` per content block | Whole-message mode path. |
| `LogMsg::Stdout(line)` whose JSON has `type: "stream_event"` | `agui.ts` partial-message-mode path | Gracefully no-ops if both partial and whole are present (already deduped via host id). |
| `LogMsg::Stdout(line)` whose JSON has `type: "user"` (tool result blocks) | `ToolCallResult` events | Same as live path. |
| `LogMsg::Stdout(line)` whose JSON has `type: "result"` and `subtype: "success"` (and `is_error !== true`) | `RunFinished{outcome:{type:'success'}}` | Mirrors live `Emitter.handleResult` (`agui.ts:407-423`). |
| `LogMsg::Stdout(line)` whose JSON has `type: "result"` with non-success subtype or `is_error: true` | `RunError{message, code: subtype}` | Same path as live; **non-success result lines do not produce `RunFinished{cancelled}`**. Cancellation in the live runtime comes from the explicit `cancel()` flow, not from a result envelope. If replay needs a "cancelled" outcome, define it as a synthetic emitted by the replay scheduler (e.g., when the process row's `status='killed'`); document the divergence from live behavior. |
| `LogMsg::Stdout(line)` whose JSON has `type: "system"` and `subtype: "init"` | Optionally surface as `Custom{name:"system"}` (or drop) | Carries upstream session id in the live path; for replay we already have it from the DB. |
| `LogMsg::Stderr(line)` | Drop (or surface as `Custom{name:"stderr"}` for diagnostic mode) | Stderr is mostly executor framework noise. |
| Synthetic per-process boundaries | `RunStarted` at the start, `RunFinished{outcome:{type:'success'}}` at the end (if no `result` line emitted one already) | The replay scheduler owns these; not derived from `LogMsg::Ready/Finished` (those aren't on disk). |

Per-session synthesis:

```text
for each execution_process p in session.codingagent_processes (ordered by started_at):
  emit RunStarted{ threadId: session.id, runId: p.id }
  emit synthetic UserMessage(text = coding_agent_turns(p).prompt)
  resultEmitted = false
  for each Stdout(line) in jsonl(p):    // Stderr lines are dropped or routed to Custom{stderr}
    ParsedLine = parseStreamJsonLine(line)
    emitAgUi(ParsedLine, sink)
    if ParsedLine.type === 'result':
      resultEmitted = true             // agui.ts already produced RunFinished{success} or RunError
  if not resultEmitted:
    switch execution_processes(p).status:
      case 'killed':
        emit Custom{ name: 'run_cancelled', value: { runId: p.id } }
        emit RunError{ message: 'cancelled (replay)', code: 'cancelled' }
      case 'failed':
        emit RunError{ message: 'process failed (replay)', code: 'process_failed' }
      default:                         // 'completed' or still 'running' for an in-flight session
        emit RunFinished{ runId: p.id, outcome: { type: 'success' } }
```

Codex/Gemini: skip in v0.2. The list endpoint (§5) filters them out
or returns them with `replayable: false`.

---

## 5. API Sketch (read-only)

All routes mount under `experiments/agent-shell/server/routes.ts`. None
write to VK storage.

### 5.1 `GET /api/import/vk/sessions`

Query params: `limit` (default 20, max 100), `cursor` (opaque, for
keyset pagination on `(last_active desc, id desc)` — see "recency"
note below).

Response (200):

```json
{
  "items": [
    {
      "id": "00bba3d5-26a2-4dc4-912d-bd48ece0859d",
      "executor": "CLAUDE_CODE",
      "name": "VIB-115 spike",
      "task_title": "agent-shell v0.2 spike: import + view existing VibeKanban session conversations",
      "repo_paths": ["/var/tmp/vibe-kanban/worktrees/4308-vib-115-spike-vk"],
      "started_at": "2026-05-09T13:01:04.184Z",
      "last_active": "2026-05-09T14:12:16.364Z",
      "turn_count": 5,
      "summary": "spike + design + small implementation…",
      "replayable": true,
      "replayable_reason": null
    },
    {
      "id": "fde5f864-c225-4dd5-8f45-ff177298c1bc",
      "executor": "CODEX",
      "replayable": false,
      "replayable_reason": "executor not yet supported in v0.2 import",
      "..."
    }
  ],
  "next_cursor": "eyJ1cGRhdGVkX2F0IjoiMjAy…"
}
```

**Recency**: VK's own `Session::find_by_workspace_id`
(`crates/db/src/models/session.rs:58-87`) defines "most recently used"
as `MAX(execution_processes.created_at)` over non-`devserver`,
non-`dropped` processes, with `s.created_at` as a fallback for
sessions that have no executions. **Use the same definition** —
`s.updated_at` only changes on session metadata edits, not on agent
activity, so ordering by it would misrank.

Implementation:

1. Open `db.v2.sqlite` in **read-only** mode (`mode=ro` URI).
2. Single SQL (recency mirrors VK's Rust model):
   ```sql
   SELECT s.id, s.executor, s.name, s.created_at, s.updated_at,
          t.title AS task_title,
          COALESCE(latest_ep.last_active, s.created_at) AS last_active,
          (SELECT COUNT(*) FROM execution_processes ep
             WHERE ep.session_id = s.id AND ep.run_reason='codingagent') AS turn_count,
          (SELECT cat.summary FROM coding_agent_turns cat
             JOIN execution_processes ep ON cat.execution_process_id = ep.id
             WHERE ep.session_id = s.id AND ep.run_reason='codingagent'
             ORDER BY cat.updated_at DESC LIMIT 1) AS summary
     FROM sessions s
     JOIN workspaces w ON s.workspace_id = w.id
     JOIN tasks t ON w.task_id = t.id
     LEFT JOIN (
       SELECT ep.session_id, MAX(ep.created_at) AS last_active
         FROM execution_processes ep
        WHERE ep.run_reason != 'devserver' AND ep.dropped = 0
        GROUP BY ep.session_id
     ) latest_ep ON latest_ep.session_id = s.id
     ORDER BY last_active DESC, s.id DESC
     LIMIT ?;
   ```
3. `replayable = (executor === 'CLAUDE_CODE')` for v0.2.

### 5.2 `GET /api/import/vk/sessions/:id`

Response: `text/event-stream` (SSE), framed identically to the live
`/api/run` channel. Body: chronological AG-UI events. No `claude` is
spawned. Headers include `X-Replay-Mode: vk` so the frontend can render
a "REPLAY" badge.

Per-process loop (server-side) — mirrors the §4 synthesis loop, so the
terminal-event semantics line up with `Emitter.handleResult`:

1. Resolve `session_id` (404 if not found, 422 if `executor !== CLAUDE_CODE`).
2. SELECT processes (`run_reason='codingagent'`, ordered by `started_at ASC`).
3. For each process `p`:
   - SELECT `coding_agent_turns.prompt`, `agent_session_id` for `p`.
   - Emit `RunStarted{threadId: p.session_id, runId: p.id}`.
   - Emit synthetic user message:
     `TextMessageStart{role:'user', messageId: synth_user_<p.id>}` →
     `TextMessageContent{delta: prompt}` → `TextMessageEnd`.
   - Track `resultEmitted = false`. Stream the JSONL from disk
     (preferred) and, only if no on-disk file exists, fall back to
     concatenating `execution_process_logs.logs` rows for `p.id`
     ordered by `inserted_at` (legacy installs only — see §2.4 note).
     For each line: parse `LogMsg`. If `Stdout`, run through
     agent-shell's existing `parseStreamJsonLine` + `emitAgUi`. If
     the parsed line has `type === 'result'`, set `resultEmitted = true`
     (the emitter has already produced `RunFinished{success}` or
     `RunError` per §4's mapping).
   - **Synthetic terminal fallback** — only when `!resultEmitted`:
     branch on `execution_processes.status` for `p`:
     - `'killed'` → emit `Custom{name:'run_cancelled', value:{runId:p.id}}` then `RunError{message:'cancelled (replay)', code:'cancelled'}` (or a future dedicated cancelled outcome — TBD Phase 2).
     - `'failed'` → emit `RunError{message:'process failed (replay)', code:'process_failed'}`.
     - any other status (`'completed'`, or `'running'` for sessions still in flight) → emit `RunFinished{runId: p.id, outcome:{type:'success'}}` to bracket the SSE channel cleanly.
4. Close the SSE stream.

Backpressure: stream line-by-line; never buffer the whole JSONL. The
`MAX_LINE_BYTES` (16 MiB) constant in `parser.ts` already caps individual
lines.

### 5.3 (optional v0.2.1) `POST /api/import/vk/sessions/:id/fork`

Out of scope — needs `setMessages` + composer rework. Documented as a
TD-FOLLOWUP (mirrors VIB-115's "Out of Scope: Edit-and-fork (TD-FOLLOWUP-2)").

---

## 6. UI Surface (sketch — not implemented in Phase 1)

For v0.2.0, recommend the **lightest** possible surface:

- **No new modal.** Resolve a VK session via URL: `?vk-import=<session-id>`
  (mirrors VIB-111's existing `?cwd=` resolution mechanism).
- Header gains a "REPLAY" badge sourced from `X-Replay-Mode` / a new
  runtime flag set by `useAgentShellRuntime`.
- Composer disabled with tooltip "imported VK session — read-only" when
  in replay mode.
- A separate CLI script `bun scripts/vk-list.ts` lists recent sessions
  for users who want to copy a session id.

Rationale: keeps Phase 2 frontend changes minimal (a flag, a badge, a
disabled composer); the modal can land in v0.2.1 once the path is proven.

---

## 7. Risks (TD-level)

| Risk | Severity | Mitigation |
|---|---|---|
| **Executor coverage** — Codex/Gemini stream shapes differ from Claude | High (UX) | v0.2 gates on `executor='CLAUDE_CODE'`; list endpoint marks others `replayable: false`. Multi-executor support → Phase 3 (Option B port of normalizers). |
| **VK schema drift** — VK has 70+ migrations; future changes may rename/drop session-relevant columns | Medium | Pin to the post-2026-03 schema enumerated in §2.3 (most recent on this branch: `20260317120000_cleanup_attachment_schema`). Discovery script asserts presence of `sessions`, `coding_agent_turns`, `execution_processes`. CI step: run discovery script against a recent VK install before each release. |
| **Stream-json drift** — Anthropic CLI updates may change line shapes | Medium | `parser.ts` is already defensively typed (`{ type: string; [k: string]: unknown }`). Fallback to "skip unknown" preserves replay even if one line is unrecognized. |
| **JsonPatch absence on disk** — relying on raw `Stdout` means no benefit from VK's normalization layer | Low | Acceptable for Claude (we have our own parser). Document as a known constraint. |
| **Performance** — long sessions could be 100k+ JSONL lines, ~10s of MB | Medium | Stream parse line-by-line (already the live path); never buffer. SSE flushes per event. |
| **Privacy / leaked secrets** — VK sessions can contain pasted credentials in user prompts | Low (local-only) | Pass content through unchanged. Document the property. **Don't** add automated redaction — false negatives are worse than no redaction. |
| **Concurrent write to JSONL** — VK process is actively writing while agent-shell reads | Low | JSONL is append-only; partial last line is tolerable (`parseStreamJsonLine` returns `{kind:'parseerror'}` for the partial and we drop it). For the DB, use `mode=ro` + `nolock=1` to avoid lock contention; or read from disk file only. |
| **DB path discovery on non-Linux** — `directories::ProjectDirs` resolution differs on macOS/Windows | Low | Discovery script uses the same OS-aware logic via `os.platform()` mapping; users override via `VK_ASSET_DIR` env var. |
| **dev_assets vs prod path** — debug builds use in-repo `dev_assets/`, prod uses XDG | Low | Discovery script probes both, reports first hit. |
| **Empty sessions** (setupscript-only, no codingagent processes) | Low (cosmetic) | Filter at list-time (`HAVING turn_count > 0`). |

---

## 8. Open Questions (deferred, not blocking Phase 2)

1. Should we support **resuming** an imported session via the live
   `claude --resume` path? The data is there
   (`coding_agent_turns.agent_session_id` + `agent_message_id`) but
   collides with the "no claude spawn in replay mode" invariant.
   Punt to v0.3.
2. Should we list sessions across **all** projects in the VK install or
   filter to a specific project/repo? Default: all, with optional
   `?project_id=` filter. (Cheap to add; not blocking.)
3. Do we want a **diff view** between two VK sessions? Out of scope; nice
   future capability mentioned in VIB-115's "Why this matters".
4. Codex import via Codex's **own** rollout file
   (`~/.codex/sessions/yyyy/mm/dd/rollout-*.jsonl`) — that file is a
   richer canonical record than VK's wrapper. If multi-executor is ever
   in scope, this is the better source for Codex than VK's `Stdout`.

---

## 9. Discovery Script

`experiments/agent-shell/scripts/inspect-vk-storage.ts` — `bun`-runnable,
exits 0 on every well-formed VK install (and on a missing one with a
"not found" message — there's nothing to import).

What it prints:

- Resolved asset dir + DB path + sessions root (with sizes).
- DB existence + selected schema columns presence (sanity-check schema drift).
- DB row counts: `projects`, `sessions`, `execution_processes` (overall
  + filtered by `run_reason='codingagent'`), `coding_agent_turns`,
  `execution_process_logs`.
- Top 5 most recent sessions with executor, name, last-update, and
  turn count.
- For one sampled session: list of process JSONL files with sizes.
- For one process JSONL: counts of `Stdout`/`Stderr`/`JsonPatch`/etc.
  variants and a redacted preview of the first parseable assistant
  text fragment (truncated to 200 chars; redacts apparent
  API-key/credentials patterns).

The script does not modify any VK file. All DB access is in `mode=ro`.

---

## 10. Recommended Phase 2 Scope and Effort

**Scope (Claude-only, read-only):**

1. Backend module `experiments/agent-shell/server/vk-import/`:
   - `discovery.ts` — open DB read-only, expose `listSessions(limit, cursor)`.
   - `replay.ts` — JSONL → AG-UI event generator (reuses `parser.ts` + `agui.ts`).
   - Tiny `better-sqlite3` (or `bun:sqlite`) integration; DB path resolved
     via `assets-paths.ts` helper that mirrors VK's `directories` logic.
2. Two routes in `server/routes.ts`:
   - `GET /api/import/vk/sessions`
   - `GET /api/import/vk/sessions/:id` (SSE replay)
3. CLI helper: `bun scripts/vk-list.ts` (calls into `discovery.ts`).
4. Frontend (minimal):
   - `useAgentShellRuntime` accepts `?vk-import=<session-id>` URL param;
     hits the SSE endpoint instead of `/api/run`.
   - Header "REPLAY" badge.
   - Composer disabled in replay mode with tooltip.
5. Tests:
   - Unit: a fixture JSONL of ~30 lines (subset of a real Claude session,
     redacted) round-trips to the same `AssistantPart[]` the live parser
     produces.
   - Integration: spin up a temp SQLite DB with fixture rows + a
     fixture JSONL on disk; assert list + replay endpoints behave.
   - E2E: extend Playwright to load `?vk-import=<id>` against a mocked
     replay stream; assert "REPLAY" badge + disabled composer.
6. Docs: `experiments/agent-shell/docs/vk-import.md` + an entry in the
   side-by-side runbook.

**Effort estimate: 1.5 – 2 days (M)** for a single agent.

**Out of scope (deferred):**

- Codex / Gemini executor support.
- Edit-and-fork from imported sessions.
- Modal/dialog UI for picking a session (URL-based selection only in v0.2).
- Cross-project session-id reconciliation with live claude.

---

## 11. References

- `crates/utils/src/log_msg.rs` — `LogMsg` enum (the JSONL envelope).
- `crates/utils/src/execution_logs.rs` — on-disk path layout and writer.
- `crates/utils/src/assets.rs` — XDG / ProjectDirs resolution.
- `crates/db/src/models/execution_process_logs.rs` — DB-side model + parser.
- `crates/db/migrations/20251216142123_refactor_task_attempts_to_workspaces_sessions.sql`
  — defines `sessions` + renames `executor_sessions` → `coding_agent_turns`.
- `crates/db/migrations/20251101090000_drop_execution_process_logs_pk.sql`
  — multi-row append model for `execution_process_logs`.
- `shared/types.ts:726` — `NormalizedEntry` type (live UI representation).
- `experiments/agent-shell/server/parser.ts` — agent-shell's stream-json parser.
- `experiments/agent-shell/server/agui.ts` — agent-shell's AG-UI emitter.
- `experiments/agent-shell/web/runtime/types.ts` — `AssistantPart` shape.
- VIB-115 issue body — original problem statement and out-of-scope list.
