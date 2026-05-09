#!/usr/bin/env bun
// inspect-vk-storage.ts — read-only audit of Vibe Kanban's session storage
// for the VIB-115 import spike. Heuristically resolves the asset directory
// (XDG / Application Support / APPDATA, with an in-repo `dev_assets` fallback);
// peeks at the SQLite DB and the on-disk JSONL log files; and prints a
// human-readable report. Always exits 0 — even if VK isn't installed, the
// absence is itself useful information.
//
// **Resolver caveat**: VK's `crates/utils/src/assets.rs` uses `dev_assets/`
// **unconditionally** in `cfg!(debug_assertions)` builds and only the
// production ProjectDirs path in release builds. This script can't detect
// which build is running, so it prefers the prod path and falls back to
// `dev_assets/`. To target a debug-build install on a dev machine that has
// both, set `VK_USE_DEV_ASSETS=1` (forces the in-repo `dev_assets/`) or
// `VK_ASSET_DIR=<absolute-path>` (overrides everything).
//
// Run from the repo root:
//   bun experiments/agent-shell/scripts/inspect-vk-storage.ts

import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';

// ─── Path resolution (heuristic; see header comment for the assets.rs caveat) ──

function resolveAssetDir(): { path: string; source: string } {
  const override = process.env.VK_ASSET_DIR;
  if (override) return { path: resolve(override), source: 'VK_ASSET_DIR env' };

  // Dev-build fallback path, derived once.
  const devAssets = resolve(import.meta.dir, '../../../dev_assets');

  // Explicit opt-in for debug-build asset layout.
  if (process.env.VK_USE_DEV_ASSETS === '1') {
    return { path: devAssets, source: 'VK_USE_DEV_ASSETS=1' };
  }

  // Otherwise prefer prod ProjectDirs path; fall back to dev_assets if absent.
  const home = homedir();
  const candidates: { path: string; source: string }[] = [];
  switch (platform()) {
    case 'linux': {
      const xdg = process.env.XDG_DATA_HOME ?? join(home, '.local/share');
      candidates.push({ path: join(xdg, 'vibe-kanban'), source: 'XDG_DATA_HOME' });
      break;
    }
    case 'darwin':
      candidates.push({
        path: join(home, 'Library/Application Support/ai.bloop.vibe-kanban'),
        source: 'macOS Application Support',
      });
      break;
    case 'win32': {
      const appdata = process.env.APPDATA ?? join(home, 'AppData/Roaming');
      candidates.push({ path: join(appdata, 'bloop/vibe-kanban/data'), source: 'APPDATA' });
      break;
    }
    default:
      candidates.push({ path: join(home, '.local/share/vibe-kanban'), source: 'fallback (linux-style)' });
  }

  // Debug-build asset layout (used by VK in `cfg!(debug_assertions)`).
  candidates.push({ path: devAssets, source: 'dev_assets (debug build)' });

  for (const c of candidates) {
    if (existsSync(c.path)) return c;
  }
  return candidates[0]; // doesn't exist, but report the canonical guess
}

// ─── Filesystem helpers ────────────────────────────────────────────────

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  return `${(n / 1024 ** 3).toFixed(2)} GiB`;
}

function dirSize(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(cur);
    } catch {
      continue;
    }
    for (const name of entries) {
      const full = join(cur, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) stack.push(full);
      else {
        bytes += st.size;
        files += 1;
      }
    }
  }
  return { bytes, files };
}

// ─── SQLite probes (read-only) ─────────────────────────────────────────

interface SchemaProbe {
  table: string;
  required: readonly string[];
}

const SCHEMA_PROBES: readonly SchemaProbe[] = [
  { table: 'sessions', required: ['id', 'workspace_id', 'executor', 'created_at'] },
  {
    table: 'execution_processes',
    required: ['id', 'session_id', 'run_reason', 'started_at'],
  },
  {
    table: 'coding_agent_turns',
    required: ['id', 'execution_process_id', 'agent_session_id', 'prompt'],
  },
  { table: 'execution_process_logs', required: ['execution_id', 'logs'] },
];

interface TableShape {
  name: string;
  exists: boolean;
  missingCols: string[];
}

function probeSchema(db: Database): TableShape[] {
  return SCHEMA_PROBES.map(({ table, required }) => {
    try {
      const cols = db
        .query(`PRAGMA table_info(${table})`)
        .all() as { name: string }[];
      if (cols.length === 0) return { name: table, exists: false, missingCols: [...required] };
      const present = new Set(cols.map((c) => c.name));
      return {
        name: table,
        exists: true,
        missingCols: required.filter((r) => !present.has(r)),
      };
    } catch {
      return { name: table, exists: false, missingCols: [...required] };
    }
  });
}

function countOrNull(db: Database, sql: string): number | null {
  try {
    const row = db.query(sql).get() as { c: number } | null;
    return row?.c ?? null;
  } catch {
    return null;
  }
}

// ─── Sanitization for sample previews ──────────────────────────────────

const REDACT_PATTERNS: { re: RegExp; replacement: string }[] = [
  { re: /sk-ant-[A-Za-z0-9_-]{20,}/g, replacement: 'sk-ant-…REDACTED' },
  { re: /sk-[A-Za-z0-9_-]{20,}/g, replacement: 'sk-…REDACTED' },
  { re: /ghp_[A-Za-z0-9]{20,}/g, replacement: 'ghp_…REDACTED' },
  { re: /github_pat_[A-Za-z0-9_]{20,}/g, replacement: 'github_pat_…REDACTED' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replacement: 'AKIA…REDACTED' },
  { re: /(Bearer\s+)[A-Za-z0-9._-]{20,}/g, replacement: '$1…REDACTED' },
  // very generic high-entropy token catcher (keeps short args intact)
  { re: /\b[A-Za-z0-9_-]{40,}\b/g, replacement: '…HIGHENTROPY' },
];

function redact(s: string): string {
  let out = s;
  for (const p of REDACT_PATTERNS) out = out.replace(p.re, p.replacement);
  return out;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…(+${s.length - max} chars)`;
}

// ─── JSONL log peek ────────────────────────────────────────────────────

interface LogVariantTally {
  Stdout: number;
  Stderr: number;
  JsonPatch: number;
  SessionId: number;
  MessageId: number;
  Ready: number;
  Finished: number;
  unparseable: number;
  other: number;
}

function tallyLogVariants(jsonl: string): { tally: LogVariantTally; firstAssistantText?: string } {
  const tally: LogVariantTally = {
    Stdout: 0,
    Stderr: 0,
    JsonPatch: 0,
    SessionId: 0,
    MessageId: 0,
    Ready: 0,
    Finished: 0,
    unparseable: 0,
    other: 0,
  };
  let firstAssistantText: string | undefined;

  for (const line of jsonl.split('\n')) {
    if (line.trim() === '') continue;
    let envelope: unknown;
    try {
      envelope = JSON.parse(line);
    } catch {
      tally.unparseable += 1;
      continue;
    }
    if (envelope === 'Ready') {
      tally.Ready += 1;
      continue;
    }
    if (envelope === 'Finished') {
      tally.Finished += 1;
      continue;
    }
    if (typeof envelope !== 'object' || envelope === null) {
      tally.other += 1;
      continue;
    }
    const e = envelope as Record<string, unknown>;
    if ('Stdout' in e) {
      tally.Stdout += 1;
      if (firstAssistantText === undefined && typeof e.Stdout === 'string') {
        firstAssistantText = sniffAssistantText(e.Stdout);
      }
    } else if ('Stderr' in e) tally.Stderr += 1;
    else if ('JsonPatch' in e) tally.JsonPatch += 1;
    else if ('SessionId' in e) tally.SessionId += 1;
    else if ('MessageId' in e) tally.MessageId += 1;
    else tally.other += 1;
  }

  return { tally, firstAssistantText };
}

function sniffAssistantText(stdoutPayload: string): string | undefined {
  // Each Stdout payload may itself contain a single stream-json line.
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdoutPayload);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const p = parsed as Record<string, unknown>;
  if (p.type !== 'assistant') return undefined;
  const message = p.message as { content?: { type: string; text?: string }[] } | undefined;
  const block = message?.content?.find((b) => b.type === 'text' && typeof b.text === 'string');
  return block?.text;
}

// ─── Report rendering ──────────────────────────────────────────────────

function header(title: string): void {
  const bar = '═'.repeat(Math.max(20, title.length + 2));
  console.log(`\n${bar}\n ${title}\n${bar}`);
}

function row(label: string, value: string | number | null | undefined): void {
  const v = value === null || value === undefined ? '—' : String(value);
  console.log(`  ${label.padEnd(30)} ${v}`);
}

// ─── Main ──────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  header('VIB-115 — Vibe Kanban storage inspector (read-only)');

  const asset = resolveAssetDir();
  row('Asset directory', asset.path);
  row('Source', asset.source);
  row('Exists', existsSync(asset.path) ? 'yes' : 'no');

  if (!existsSync(asset.path)) {
    console.log(
      '\nNo VK install found at this path. Set VK_ASSET_DIR to point at a real install.',
    );
    process.exit(0);
  }

  // Sessions dir
  const sessionsRoot = join(asset.path, 'sessions');
  const dbPath = join(asset.path, 'db.v2.sqlite');

  header('On-disk session JSONL files');
  if (existsSync(sessionsRoot)) {
    const sz = dirSize(sessionsRoot);
    row('sessions/ path', sessionsRoot);
    row('sessions/ total size', fmtBytes(sz.bytes));
    row('sessions/ file count', sz.files);
  } else {
    row('sessions/ path', `${sessionsRoot} (missing)`);
  }

  // DB
  header('SQLite DB');
  if (!existsSync(dbPath)) {
    row('db.v2.sqlite', `${dbPath} (missing)`);
    process.exit(0);
  }
  row('db.v2.sqlite', dbPath);
  row('db.v2.sqlite size', fmtBytes(statSync(dbPath).size));

  let db: Database;
  try {
    db = new Database(dbPath, { readonly: true, safeIntegers: false });
    db.exec('PRAGMA query_only = ON');
  } catch (e) {
    row('open status', `error: ${(e as Error).message}`);
    process.exit(0);
  }

  // Schema probe
  header('Schema probe');
  for (const t of probeSchema(db)) {
    if (!t.exists) row(t.name, 'MISSING');
    else if (t.missingCols.length > 0) row(t.name, `present (missing cols: ${t.missingCols.join(', ')})`);
    else row(t.name, 'present');
  }

  // Counts
  header('Row counts');
  row('projects', countOrNull(db, 'SELECT COUNT(*) AS c FROM projects'));
  row('tasks', countOrNull(db, 'SELECT COUNT(*) AS c FROM tasks'));
  row('workspaces', countOrNull(db, 'SELECT COUNT(*) AS c FROM workspaces'));
  row('sessions', countOrNull(db, 'SELECT COUNT(*) AS c FROM sessions'));
  row(
    'execution_processes (all)',
    countOrNull(db, 'SELECT COUNT(*) AS c FROM execution_processes'),
  );
  row(
    "execution_processes (codingagent)",
    countOrNull(
      db,
      "SELECT COUNT(*) AS c FROM execution_processes WHERE run_reason='codingagent'",
    ),
  );
  row('coding_agent_turns', countOrNull(db, 'SELECT COUNT(*) AS c FROM coding_agent_turns'));
  row(
    'execution_process_logs (rows)',
    countOrNull(db, 'SELECT COUNT(*) AS c FROM execution_process_logs'),
  );

  // Top sessions. Recency mirrors VK's `Session::find_by_workspace_id`
  // (`crates/db/src/models/session.rs:58-87`): MAX(execution_processes.created_at)
  // over non-devserver, non-dropped processes, with sessions.created_at
  // fallback. Using `sessions.updated_at` would misorder (it only changes
  // on session metadata edits).
  header('Top 5 most recently active sessions');
  let topSessions: { id: string; executor: string | null; name: string | null;
                    last_active: string; turn_count: number }[] = [];
  try {
    topSessions = db
      .query(
        `SELECT lower(hex(s.id)) AS id, s.executor, s.name,
                COALESCE(latest_ep.last_active, s.created_at) AS last_active,
                (SELECT COUNT(*) FROM execution_processes ep
                   WHERE ep.session_id = s.id AND ep.run_reason='codingagent') AS turn_count
           FROM sessions s
           LEFT JOIN (
             SELECT ep.session_id, MAX(ep.created_at) AS last_active
               FROM execution_processes ep
              WHERE ep.run_reason != 'devserver' AND ep.dropped = 0
              GROUP BY ep.session_id
           ) latest_ep ON latest_ep.session_id = s.id
          ORDER BY last_active DESC, s.id DESC
          LIMIT 5`,
      )
      .all() as typeof topSessions;
  } catch (e) {
    row('error', (e as Error).message);
  }

  for (const s of topSessions) {
    const idFmt = `${s.id.slice(0, 8)}-${s.id.slice(8, 12)}-${s.id.slice(12, 16)}-${s.id.slice(16, 20)}-${s.id.slice(20)}`;
    console.log(
      `  ${idFmt}  ${(s.executor ?? '—').padEnd(14)} turns=${String(s.turn_count).padStart(3)}  last_active=${s.last_active}  name=${s.name ?? '—'}`,
    );
  }

  // Sample one session's JSONL files. Prefer Claude — that's the v0.2 import
  // target — so the variant tally and assistant-text preview are meaningful.
  header('Sampled session — process JSONL files');
  const sampleSession =
    topSessions.find((s) => s.executor === 'CLAUDE_CODE' && s.turn_count > 0) ??
    topSessions.find((s) => s.turn_count > 0) ??
    topSessions[0];
  if (!sampleSession) {
    console.log('  (no sessions to sample)');
    db.close();
    process.exit(0);
  }
  const idFmt = `${sampleSession.id.slice(0, 8)}-${sampleSession.id.slice(8, 12)}-${sampleSession.id.slice(12, 16)}-${sampleSession.id.slice(16, 20)}-${sampleSession.id.slice(20)}`;
  row('Sampled session id', idFmt);
  row('  executor', sampleSession.executor);
  row('  turn_count', sampleSession.turn_count);

  const prefix = idFmt.slice(0, 2);
  const sessionDir = join(sessionsRoot, prefix, idFmt, 'processes');
  if (!existsSync(sessionDir)) {
    console.log(`  (no process dir at ${sessionDir})`);
    db.close();
    process.exit(0);
  }
  const processFiles = readdirSync(sessionDir).filter((f) => f.endsWith('.jsonl'));
  for (const f of processFiles) {
    const full = join(sessionDir, f);
    row(`  ${f}`, fmtBytes(statSync(full).size));
  }

  // Tally one process JSONL. Prefer the largest file — that's likely the
  // codingagent process with chat content, not the setupscript or env probe.
  header('Sampled process JSONL — LogMsg variant tally');
  const sampleFile = processFiles
    .map((f) => ({ f, size: statSync(join(sessionDir, f)).size }))
    .filter((x) => x.size > 0)
    .sort((a, b) => b.size - a.size)[0]?.f;
  if (!sampleFile) {
    console.log('  (all process JSONL files empty)');
    db.close();
    process.exit(0);
  }
  row('  sample file', sampleFile);
  const text = await readFile(join(sessionDir, sampleFile), 'utf8');
  const { tally, firstAssistantText } = tallyLogVariants(text);
  for (const [k, v] of Object.entries(tally)) row(`  ${k}`, v);

  if (firstAssistantText !== undefined) {
    header('First assistant text fragment (sanitized)');
    console.log(`  ${truncate(redact(firstAssistantText), 200)}`);
  } else {
    header('First assistant text fragment');
    console.log('  (none found in this process — may be tool-only or non-Claude executor)');
  }

  db.close();
  console.log('\nDone.');
}

main().catch((e: unknown) => {
  console.error(`\nfatal: ${(e as Error).message}`);
  process.exit(0); // spike script — partial output is still useful, never block CI
});
