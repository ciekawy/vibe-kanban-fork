// VIB-137 — read-only enumeration of Vibe Kanban session JSONL files.
//
// VK persists per-process logs at:
//   <vkDir>/<2-char-uuid-prefix>/<session_uuid>/processes/<process_uuid>.jsonl
//
// (See `.holicode/specs/agent-shell/spike-vk-session-import.md` §2.2 for the
// layout reference and `crates/utils/src/execution_logs.rs` for VK's writer.)
//
// For v1 the agent-shell session picker only needs a row per VK session — we
// don't replay content yet (that's TD-FOLLOWUP per the VIB-115 spike). We
// aggregate the per-process JSONLs by their parent session_uuid:
//   * `id` = session_uuid (matches VK's primary key)
//   * `turn_count` ≈ number of process JSONLs (each `codingagent` process is
//     one turn from the user's perspective)
//   * `started_at` / `last_active_at` come from process file mtimes — VK's
//     authoritative timestamps live in SQLite, but we deliberately don't
//     reach into the DB here to keep this provider purely directory-based
//     for everything except title resolution (VIB-185).
//   * `name` (VIB-185) is resolved via the SQLite `db.v2.sqlite` join chain
//     `sessions.name → workspaces.name → tasks.title → coding_agent_turns
//     .prompt`, with a JSONL `{"type":"user",...}` parse and a final
//     `vk:<id-prefix>` fallback. Surfaces a meaningful label in the
//     picker instead of the prior `(vk session)` placeholder.
//   * `cwd` carries `sessions.agent_working_dir` when the DB is available
//     (a short worktree slug like "holicode"), otherwise empty string.
//     Kept for layout compat with the native session row shape; the picker
//     no longer relies on it for VK rows once `name` is set.

import { Database } from 'bun:sqlite';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface VkSessionSummary {
  id: string;
  // VIB-185 — resolved human-readable title (SQLite-first, JSONL fallback,
  // `vk:<id-prefix>` as last resort). Never empty.
  name: string;
  cwd: string;
  started_at: number;
  last_active_at: number;
  turn_count: number;
  status: 'released';
  source: 'vk';
}

// Cap for prompt-derived titles. 80 chars is the consensus "single line"
// length across the picker's panel + the surrounding meta column; longer
// strings ellipsis-cut by CSS but the truncated form is what we persist
// in the JSON so the wire size doesn't balloon for chatty prompts.
const MAX_TITLE_LEN = 80;

// VK shards by lowercase hex. Used by both `listVkSessions` and
// `isVkSessionId` so enumeration and the read-only-probe agree on what
// counts as a VK-shaped path — without this, malformed/uppercase shard
// trees could be listed as `source: 'vk'` rows but then 404 (instead of
// the documented 403) on a subsequent POST /messages. CODEX VIB-137 R1.
const VK_SHARD_RE = /^[0-9a-f]{2}$/;
// Lowercase RFC 4122 UUID. VK assigns session ids via `uuid::Uuid::new_v4`
// and writes them lowercase; uppercase or non-UUID directory names under
// a shard are foreign and must not surface as VK rows.
const VK_SESSION_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isValidVkShardAndId(shard: string, sessionId: string): boolean {
  if (!VK_SHARD_RE.test(shard)) return false;
  if (!VK_SESSION_ID_RE.test(sessionId)) return false;
  // The shard must be a prefix of the session id; an entry like
  // `00/aaaa...` is misfiled and shouldn't be surfaced.
  return sessionId.startsWith(shard);
}

// ─── VIB-185: SQLite title resolver ───────────────────────────────────

interface VkDbRow {
  s_name: string | null;
  w_name: string | null;
  t_title: string | null;
  awd: string | null;
}

// Pre-built map of lowercase session-uuid → row data. Constructed once
// per `listVkSessions` call so the per-session `summarizeVkSession`
// lookup is O(1). On DB read failure (missing/corrupt) the map is empty
// and every session falls through to the JSONL / prefix fallbacks —
// matching the pre-VIB-185 silent-degradation pattern.
type VkDbIndex = Map<string, VkDbRow>;

function uuidHexToLower(hexUpper: string): string {
  // SQLite `hex()` emits uppercase, no dashes (32 chars). Convert to the
  // canonical lowercase dashed UUID matching VK's directory names.
  const lower = hexUpper.toLowerCase();
  return `${lower.slice(0, 8)}-${lower.slice(8, 12)}-${lower.slice(12, 16)}-${lower.slice(16, 20)}-${lower.slice(20, 32)}`;
}

function openVkDb(dbPath: string): Database | undefined {
  try {
    // `readonly` + `create: false` so a missing DB raises rather than
    // silently spawning an empty file under the user's data dir.
    return new Database(dbPath, { readonly: true, create: false });
  } catch {
    return undefined;
  }
}

// Builds the title-index map. Returns an empty Map if the DB is missing
// or unreadable. Synchronous — `bun:sqlite` is sync and a single bulk
// query over the `sessions` table is ~15ms for ~800 rows (measured).
export function buildVkDbIndex(dbPath: string | undefined): VkDbIndex {
  const index: VkDbIndex = new Map();
  if (!dbPath) return index;
  const db = openVkDb(dbPath);
  if (!db) return index;
  try {
    // No subquery for `first_prompt` here — measured at 200ms+ over the
    // full sessions table and unnecessary in practice (every observed
    // session had at least one of `sessions.name`, `workspaces.name`, or
    // `tasks.title` populated). The rare miss is handled by the lazy
    // per-session `lookupFirstPrompt` below.
    const rows = db
      .query(
        `SELECT hex(s.id) AS sid,
                s.name AS s_name,
                s.agent_working_dir AS awd,
                w.name AS w_name,
                t.title AS t_title
         FROM sessions s
         LEFT JOIN workspaces w ON w.id = s.workspace_id
         LEFT JOIN tasks t ON t.id = w.task_id`,
      )
      .all() as Array<{
      sid: string;
      s_name: string | null;
      awd: string | null;
      w_name: string | null;
      t_title: string | null;
    }>;
    for (const r of rows) {
      index.set(uuidHexToLower(r.sid), {
        s_name: r.s_name,
        w_name: r.w_name,
        t_title: r.t_title,
        awd: r.awd,
      });
    }
  } catch {
    // Schema drift / corrupt DB → degrade silently to prefix fallbacks.
  } finally {
    db.close();
  }
  return index;
}

// Lazy single-session lookup of the oldest `coding_agent_turns.prompt`.
// Used only for the rare case where the bulk-join produced no name
// signal — see `resolveTitle` below. Returns undefined on miss / error.
function lookupFirstPrompt(
  dbPath: string,
  sessionId: string,
): string | undefined {
  const db = openVkDb(dbPath);
  if (!db) return undefined;
  try {
    const hex = sessionId.replace(/-/g, '');
    const buf = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      buf[i] = Number.parseInt(hex.substr(i * 2, 2), 16);
    }
    const row = db
      .query(
        `SELECT cat.prompt AS prompt
         FROM coding_agent_turns cat
         JOIN execution_processes ep ON ep.id = cat.execution_process_id
         WHERE ep.session_id = ?
           AND cat.prompt IS NOT NULL
           AND cat.prompt != ''
         ORDER BY cat.created_at ASC
         LIMIT 1`,
      )
      .get(buf) as { prompt?: string } | undefined;
    return typeof row?.prompt === 'string' ? row.prompt : undefined;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

function truncateTitle(s: string): string {
  // Normalise whitespace so a multi-line prompt collapses to a single
  // line in the picker. `\s+` covers \n, \r, \t, and runs of spaces.
  const flat = s.replace(/\s+/g, ' ').trim();
  if (flat.length <= MAX_TITLE_LEN) return flat;
  return flat.slice(0, MAX_TITLE_LEN - 1).trimEnd() + '…';
}

// VIB-185 — JSONL fallback for the rare case where neither the DB join
// nor the prompt subquery yields a title. Reads the first JSONL file in
// the session's `processes/` dir line-by-line and looks for Claude's
// `{"type":"user","message":{"role":"user","content":"<text>"}}` envelope
// wrapped in a `Stdout` outer line. Codex JSONLs don't carry the prompt
// in this shape, so this path is best-effort for Claude sessions only;
// Codex misses fall through to the `vk:<prefix>` final fallback. The
// scan stops after the first match or after `MAX_JSONL_PROBE_LINES`
// lines — bounded so a runaway log file can't stall the picker.
const MAX_JSONL_PROBE_LINES = 50;

async function extractFirstUserMessageFromJsonl(
  sessionDir: string,
): Promise<string | undefined> {
  const processesPath = join(sessionDir, 'processes');
  let entries: string[];
  try {
    entries = await readdir(processesPath);
  } catch {
    return undefined;
  }
  const jsonlFiles = entries.filter((f) => f.endsWith('.jsonl')).sort(); // deterministic — earliest by lexical order (matches mtime
  //           order for the common case where VK names files by uuid in
  //           creation order, but the file we want is "any one with a
  //           user message" so the ordering is informational).
  for (const f of jsonlFiles) {
    let text: string;
    try {
      text = await Bun.file(join(processesPath, f)).text();
    } catch {
      continue;
    }
    const lines = text.split('\n');
    const probeLimit = Math.min(lines.length, MAX_JSONL_PROBE_LINES);
    for (let i = 0; i < probeLimit; i++) {
      const line = lines[i];
      if (!line) continue;
      // VK envelopes: `{"Stdout":"...stringified JSON..."}` or
      // `{"Stderr":"..."}`. We only care about Stdout.
      let envelope: { Stdout?: unknown };
      try {
        envelope = JSON.parse(line) as { Stdout?: unknown };
      } catch {
        continue;
      }
      const inner = envelope.Stdout;
      if (typeof inner !== 'string') continue;
      // Strip a trailing newline so the inner JSON parses cleanly.
      let parsed: {
        type?: string;
        message?: { role?: string; content?: unknown };
      };
      try {
        parsed = JSON.parse(inner) as typeof parsed;
      } catch {
        continue;
      }
      if (parsed.type !== 'user') continue;
      const role = parsed.message?.role;
      const content = parsed.message?.content;
      if (role !== 'user') continue;
      // Claude's prompt can arrive as either a plain string or an
      // array of content blocks (`[{type:"text",text:"..."}]`). Handle
      // both — array form is the modern wire format.
      if (typeof content === 'string' && content.trim()) {
        return content;
      }
      if (Array.isArray(content)) {
        for (const block of content) {
          if (
            block &&
            typeof block === 'object' &&
            (block as { type?: string }).type === 'text' &&
            typeof (block as { text?: string }).text === 'string' &&
            (block as { text: string }).text.trim()
          ) {
            return (block as { text: string }).text;
          }
        }
      }
    }
  }
  return undefined;
}

// Final resolver — applies the four-step cascade described in the
// module doc-comment. Always returns a non-empty title; the `vk:<prefix>`
// branch makes the function total.
async function resolveTitle(
  sessionDir: string,
  id: string,
  dbRow: VkDbRow | undefined,
  dbPath: string | undefined,
): Promise<string> {
  if (dbRow) {
    const s = (dbRow.s_name ?? '').trim();
    if (s) return truncateTitle(s);
    const w = (dbRow.w_name ?? '').trim();
    if (w) return truncateTitle(w);
    const t = (dbRow.t_title ?? '').trim();
    if (t) return truncateTitle(t);
  }
  // Bulk join produced no name — try the per-session prompt subquery.
  if (dbPath) {
    const prompt = lookupFirstPrompt(dbPath, id);
    if (prompt && prompt.trim()) return truncateTitle(prompt);
  }
  // DB miss entirely (orphaned on-disk session, or DB unavailable) —
  // try parsing the first user message out of the JSONL.
  const jsonlPrompt = await extractFirstUserMessageFromJsonl(sessionDir);
  if (jsonlPrompt) return truncateTitle(jsonlPrompt);
  return `vk:${id.slice(0, 8)}`;
}

// VIB-185 — `agent_working_dir` is a worktree slug, not an absolute
// path. Surfacing it as `cwd` gives the picker's secondary line a
// meaningful "where did this run" hint when the title alone is
// ambiguous (e.g. multiple sessions on the same story across repos).
// Falls back to '' when the DB is unavailable — the picker treats
// empty cwd as "suppress the secondary line".
function cwdForVk(dbRow: VkDbRow | undefined): string {
  const awd = (dbRow?.awd ?? '').trim();
  return awd;
}

// ─── VIB-137 / VIB-141 / VIB-185: list + single-session helpers ───────

export async function listVkSessions(
  vkDir: string,
  dbPath?: string,
): Promise<VkSessionSummary[]> {
  let prefixDirs: string[];
  try {
    prefixDirs = await readdir(vkDir);
  } catch {
    // Directory missing / unreadable → empty list. VK import is opt-in
    // and the picker should degrade gracefully if the configured path
    // doesn't exist (e.g., user pointed it at a host that's never run VK).
    return [];
  }

  // VIB-185 — bulk-fetch the title index ONCE before enumerating. The
  // resolver then does O(1) lookups per session instead of N round-
  // trips to SQLite.
  const dbIndex = buildVkDbIndex(dbPath);

  const summaries: VkSessionSummary[] = [];
  await Promise.all(
    prefixDirs.map(async (prefix) => {
      // Skip non-shard entries up-front — `~/.local/share/vibe-kanban/`
      // contains other artefacts (config.json, db.v2.sqlite, …) and a
      // user pointing the env var at a wrong root shouldn't see those
      // surface as fake sessions.
      if (!VK_SHARD_RE.test(prefix)) return;
      const prefixPath = join(vkDir, prefix);
      let prefixStat;
      try {
        prefixStat = await stat(prefixPath);
      } catch {
        return;
      }
      if (!prefixStat.isDirectory()) return;
      let sessionDirs: string[];
      try {
        sessionDirs = await readdir(prefixPath);
      } catch {
        return;
      }
      await Promise.all(
        sessionDirs.map(async (sessionId) => {
          if (!isValidVkShardAndId(prefix, sessionId)) return;
          const summary = await summarizeVkSession(
            join(prefixPath, sessionId),
            sessionId,
            dbIndex.get(sessionId),
            dbPath,
          );
          if (summary) summaries.push(summary);
        }),
      );
    }),
  );
  return summaries;
}

// Returns a summary for `<sessionDir>/processes/*.jsonl` if at least one
// process JSONL is present; otherwise undefined so the caller can filter
// out empty session shells (e.g., a session that registered in VK but never
// spawned an executor).
async function summarizeVkSession(
  sessionDir: string,
  id: string,
  dbRow: VkDbRow | undefined,
  dbPath: string | undefined,
): Promise<VkSessionSummary | undefined> {
  const processesPath = join(sessionDir, 'processes');
  let entries: string[];
  try {
    entries = await readdir(processesPath);
  } catch {
    return undefined;
  }
  const jsonlFiles = entries.filter((f) => f.endsWith('.jsonl'));
  if (jsonlFiles.length === 0) return undefined;

  let maxMtime = 0;
  let minMtime = Number.POSITIVE_INFINITY;
  await Promise.all(
    jsonlFiles.map(async (f) => {
      try {
        const s = await stat(join(processesPath, f));
        const t = s.mtimeMs;
        if (t > maxMtime) maxMtime = t;
        if (t < minMtime) minMtime = t;
      } catch {
        /* skip unreadable entry */
      }
    }),
  );
  if (maxMtime === 0) return undefined;

  const name = await resolveTitle(sessionDir, id, dbRow, dbPath);
  return {
    id,
    name,
    cwd: cwdForVk(dbRow),
    started_at: minMtime === Number.POSITIVE_INFINITY ? maxMtime : minMtime,
    last_active_at: maxMtime,
    turn_count: jsonlFiles.length,
    status: 'released',
    source: 'vk',
  };
}

// Lightweight existence probe used by route handlers to distinguish a
// VK-owned id (read-only → 403 on writes) from an unknown id (404). Cheaper
// than re-listing every session on every POST: stat a single deterministic
// path computed from the 2-char uuid-prefix shard.
export async function isVkSessionId(
  vkDir: string,
  id: string,
): Promise<boolean> {
  if (id.length < 2) return false;
  const prefix = id.slice(0, 2);
  // Same shape constraints as `listVkSessions`: only a lowercase-hex shard
  // containing a lowercase UUID-shaped session id whose prefix matches the
  // shard counts as VK. Rejecting first prevents arbitrary input from
  // driving stat calls into unintended paths.
  if (!isValidVkShardAndId(prefix, id)) return false;
  try {
    const s = await stat(join(vkDir, prefix, id, 'processes'));
    return s.isDirectory();
  } catch {
    return false;
  }
}

// VIB-141 — single-session lookup used by `GET /api/sessions/:id` to back
// the session-picker's click-to-load on VK rows. Same shape constraints as
// `listVkSessions` / `isVkSessionId`; returns undefined when the id is
// malformed, the shard tree is missing, or the session has no process
// JSONLs (i.e., the same "empty session shell" filter the list applies).
export async function getVkSession(
  vkDir: string,
  id: string,
  dbPath?: string,
): Promise<VkSessionSummary | undefined> {
  if (id.length < 2) return undefined;
  const prefix = id.slice(0, 2);
  if (!isValidVkShardAndId(prefix, id)) return undefined;
  // Single-session DB lookup — open the DB and run a targeted query
  // for just this id rather than building the full index. Cheaper for
  // the single-row path even though `buildVkDbIndex` would also work.
  let dbRow: VkDbRow | undefined;
  if (dbPath) {
    const db = openVkDb(dbPath);
    if (db) {
      try {
        const hex = id.replace(/-/g, '');
        const buf = new Uint8Array(16);
        for (let i = 0; i < 16; i++) {
          buf[i] = Number.parseInt(hex.substr(i * 2, 2), 16);
        }
        const row = db
          .query(
            `SELECT s.name AS s_name,
                    s.agent_working_dir AS awd,
                    w.name AS w_name,
                    t.title AS t_title
             FROM sessions s
             LEFT JOIN workspaces w ON w.id = s.workspace_id
             LEFT JOIN tasks t ON t.id = w.task_id
             WHERE s.id = ?
             LIMIT 1`,
          )
          .get(buf) as VkDbRow | undefined;
        if (row) dbRow = row;
      } catch {
        /* schema drift — fall through to JSONL / prefix fallback */
      } finally {
        db.close();
      }
    }
  }
  return summarizeVkSession(join(vkDir, prefix, id), id, dbRow, dbPath);
}

// VIB-159 — list the per-process JSONL paths for a VK session, sorted by
// mtime ascending (= turn order from the user's perspective; each
// `processes/<pid>.jsonl` is one VK `codingagent` run = one turn). Used
// by `vk-replay.ts` to drive the per-turn replay loop. Returns an empty
// list when the id is malformed, the shard tree is missing, or no process
// files exist — matching the "empty shell" filter `listVkSessions` /
// `getVkSession` already apply at the row level.
export interface VkProcessFile {
  processId: string;
  path: string;
  mtimeMs: number;
}

export async function listVkProcesses(
  vkDir: string,
  sessionId: string,
): Promise<VkProcessFile[]> {
  if (sessionId.length < 2) return [];
  const prefix = sessionId.slice(0, 2);
  if (!isValidVkShardAndId(prefix, sessionId)) return [];
  const processesPath = join(vkDir, prefix, sessionId, 'processes');
  let entries: string[];
  try {
    entries = await readdir(processesPath);
  } catch {
    return [];
  }
  const out: VkProcessFile[] = [];
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.endsWith('.jsonl')) return;
      const path = join(processesPath, entry);
      try {
        const s = await stat(path);
        out.push({
          processId: entry.slice(0, -'.jsonl'.length),
          path,
          mtimeMs: s.mtimeMs,
        });
      } catch {
        /* skip unreadable */
      }
    }),
  );
  // Stable order: mtime ascending; tie-break by processId so two files
  // with identical mtimes (rare; same-tick writes) replay deterministically.
  out.sort((a, b) =>
    a.mtimeMs !== b.mtimeMs
      ? a.mtimeMs - b.mtimeMs
      : a.processId.localeCompare(b.processId),
  );
  return out;
}
