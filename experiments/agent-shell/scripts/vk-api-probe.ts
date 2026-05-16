#!/usr/bin/env bun
/**
 * vk-api-probe.ts — VIB-160 spike companion
 *
 * Read-only probe of a locally-running Vibe Kanban backend. Discovers the
 * server on common dev ports, hits a handful of safe GET endpoints, then
 * opens a few WebSocket streams for a short window to confirm wire shapes.
 *
 * Side effects: none. GETs + passive WS subscriptions that close after
 * ~3s each. No mutations.
 *
 * If VK is not running, the script prints the source-derived expected
 * shapes (cross-referenced to the spike doc) and exits 0.
 */

const CANDIDATE_HOSTS = [
  process.env.VK_HOST,
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:8080',
  'http://localhost:8765',
  'http://127.0.0.1:3000',
].filter((x): x is string => !!x);

const WS_PROBE_MS = 3000;
const MAX_WS_MSGS = 8;

type Json = Record<string, unknown>;

async function discoverHost(): Promise<string | null> {
  for (const host of CANDIDATE_HOSTS) {
    try {
      const r = await fetch(`${host}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok || r.status < 500) return host;
    } catch {
      /* keep trying */
    }
  }
  return null;
}

async function probeGet(host: string, path: string): Promise<{ status: number | string; preview: string }> {
  try {
    const r = await fetch(`${host}${path}`, { signal: AbortSignal.timeout(3000) });
    const text = await r.text();
    return { status: r.status, preview: text.slice(0, 300).replace(/\s+/g, ' ') };
  } catch (e) {
    return { status: 'unreachable', preview: String(e) };
  }
}

async function probeWs(
  host: string,
  path: string,
  label: string,
): Promise<{ messages: string[]; firstShape: string | null }> {
  const wsUrl = host.replace(/^http/, 'ws') + path;
  const messages: string[] = [];
  let firstShape: string | null = null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({ messages, firstShape });
    };
    let timer: ReturnType<typeof setTimeout>;
    try {
      const ws = new WebSocket(wsUrl);
      ws.addEventListener('open', () => messages.push(`[${label}] OPEN`));
      ws.addEventListener('message', (ev) => {
        const data = typeof ev.data === 'string' ? ev.data : '[binary]';
        if (!firstShape) {
          try {
            const parsed = JSON.parse(data) as Json;
            firstShape = describeShape(parsed);
          } catch {
            firstShape = `non-json: ${data.slice(0, 80)}`;
          }
        }
        messages.push(`[${label}] MSG ${data.slice(0, 220)}`);
        if (messages.length >= MAX_WS_MSGS) {
          try { ws.close(); } catch { /* ignore */ }
          clearTimeout(timer);
          finish();
        }
      });
      ws.addEventListener('error', () => {
        messages.push(`[${label}] ERROR`);
        clearTimeout(timer);
        finish();
      });
      ws.addEventListener('close', (ev) => {
        messages.push(`[${label}] CLOSE code=${ev.code}`);
        clearTimeout(timer);
        finish();
      });
      timer = setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
        finish();
      }, WS_PROBE_MS);
    } catch (e) {
      messages.push(`[${label}] THROW ${String(e)}`);
      finish();
    }
  });
}

function describeShape(v: unknown, depth = 0): string {
  if (depth > 3) return '…';
  if (v === null) return 'null';
  if (Array.isArray(v)) return `[${v.length === 0 ? '' : describeShape(v[0], depth + 1) + (v.length > 1 ? ', …' : '')}]`;
  if (typeof v === 'object') {
    const obj = v as Json;
    const keys = Object.keys(obj).slice(0, 6);
    return `{${keys.map((k) => `${k}: ${describeShape(obj[k], depth + 1)}`).join(', ')}${Object.keys(obj).length > 6 ? ', …' : ''}}`;
  }
  return typeof v;
}

function printExpectedShapes(): void {
  console.log(`
VK not detected on any candidate port (${CANDIDATE_HOSTS.join(', ')}).

Expected shapes (from source, cross-referenced in the spike doc):

  GET  /api/health           → ApiResponse<"OK">
  GET  /api/info             → ApiResponse<UserSystemInfo>
  GET  /api/workspaces       → ApiResponse<Vec<Workspace>>
  GET  /api/sessions?workspace_id=<uuid>     → ApiResponse<Vec<Session>>
  GET  /api/sessions/{id}    → ApiResponse<Session>
  WS   /api/execution-processes/stream/session/ws?session_id=<uuid>
                             → Stream<JsonPatch over execution_processes[]>
  WS   /api/execution-processes/{exec_id}/raw-logs/ws
                             → Stream<JsonPatch over entries[]> (Stdout/Stderr wrap)
  WS   /api/execution-processes/{exec_id}/normalized-logs/ws
                             → Stream<JsonPatch over entries[]> (normalized)
  WS   /api/approvals/stream/ws
                             → snapshot patch → {"Ready":[]} → live JsonPatch
  POST /api/approvals/{id}/respond            → ApiResponse<ApprovalOutcome>
  WS   /api/workspaces/{id}/git/diff/ws       → JsonPatch over diff state

Auth note: SignedWsUpgrade (crates/server/src/middleware/signed_ws.rs) uses
SigningMode::LocalPlain when no relay session is present, so a local
agent-shell process can connect without WS signing. Cloud/remote requires
Ed25519 request signatures via relay_control::signing.
`);
}

async function main(): Promise<void> {
  const host = await discoverHost();
  if (!host) {
    printExpectedShapes();
    return;
  }

  console.log(`# VK detected at ${host}\n`);

  const safeGets = ['/api/health', '/api/info', '/api/workspaces', '/api/organizations'];
  for (const p of safeGets) {
    const { status, preview } = await probeGet(host, p);
    console.log(`GET ${p}  →  ${status}`);
    console.log(`     ${preview}`);
  }
  console.log();

  // Discovery chain: workspace → session → execution-processes WS
  let workspaceId: string | null = null;
  let sessionId: string | null = null;
  try {
    const wsResp = (await fetch(`${host}/api/workspaces`).then((r) => r.json())) as { data?: Array<{ id: string; updated_at: string }> };
    const workspaces = wsResp.data ?? [];
    workspaces.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    workspaceId = workspaces[0]?.id ?? null;
    if (workspaceId) {
      const sResp = (await fetch(`${host}/api/sessions?workspace_id=${workspaceId}`).then((r) => r.json())) as { data?: Array<{ id: string }> };
      sessionId = sResp.data?.[0]?.id ?? null;
    }
  } catch (e) {
    console.log(`# discovery failed: ${String(e)}`);
  }

  console.log(`# discovered workspace=${workspaceId} session=${sessionId}\n`);

  if (sessionId) {
    const r = await probeWs(
      host,
      `/api/execution-processes/stream/session/ws?session_id=${sessionId}`,
      'session-procs',
    );
    console.log(`# /api/execution-processes/stream/session/ws — first shape: ${r.firstShape ?? '(no message)'}`);
    for (const m of r.messages.slice(0, 4)) console.log(`  ${m}`);
    console.log();
  }

  // Approvals WS — emits snapshot + Ready even if no active approvals
  const approvals = await probeWs(host, `/api/approvals/stream/ws`, 'approvals');
  console.log(`# /api/approvals/stream/ws — first shape: ${approvals.firstShape ?? '(no message)'}`);
  for (const m of approvals.messages.slice(0, 4)) console.log(`  ${m}`);
  console.log();

  // Workspace diff WS — passive
  if (workspaceId) {
    const diff = await probeWs(host, `/api/workspaces/${workspaceId}/git/diff/ws?stats_only=true`, 'diff');
    console.log(`# /api/workspaces/{id}/git/diff/ws — first shape: ${diff.firstShape ?? '(no message)'}`);
    for (const m of diff.messages.slice(0, 4)) console.log(`  ${m}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(0); // never fail the probe
});
