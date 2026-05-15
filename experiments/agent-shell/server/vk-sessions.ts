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
//     reach into the DB here to keep this provider purely directory-based.
//   * `cwd` is left as a placeholder. The JSONL envelopes only carry
//     `Stdout`/`Stderr` payloads (per spike §2.4); cwd lives in
//     `sessions.agent_working_dir` in the DB. Surfacing it cleanly is a
//     follow-up.

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface VkSessionSummary {
  id: string;
  cwd: string;
  started_at: number;
  last_active_at: number;
  turn_count: number;
  status: 'released';
  source: 'vk';
}

const VK_CWD_PLACEHOLDER = '(vk session)';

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

export async function listVkSessions(vkDir: string): Promise<VkSessionSummary[]> {
  let prefixDirs: string[];
  try {
    prefixDirs = await readdir(vkDir);
  } catch {
    // Directory missing / unreadable → empty list. VK import is opt-in
    // and the picker should degrade gracefully if the configured path
    // doesn't exist (e.g., user pointed it at a host that's never run VK).
    return [];
  }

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

  return {
    id,
    cwd: VK_CWD_PLACEHOLDER,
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
): Promise<VkSessionSummary | undefined> {
  if (id.length < 2) return undefined;
  const prefix = id.slice(0, 2);
  if (!isValidVkShardAndId(prefix, id)) return undefined;
  return summarizeVkSession(join(vkDir, prefix, id), id);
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
