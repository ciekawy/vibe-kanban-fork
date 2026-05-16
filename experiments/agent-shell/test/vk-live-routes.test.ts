// VIB-174 — tests for the agent-shell proxy routes that forward
// follow-up turns + approval responses to VK. We stub the upstream
// fetch via `globalThis.fetch` so the tests don't need a running VK
// backend; assertions cover both the request shape sent upstream and
// the response surface returned to the client.

import {
  describe,
  expect,
  it,
  beforeEach,
  afterEach,
  beforeAll,
  afterAll,
} from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { buildRoutes } from '../server/routes.ts';

const VK_BASE = 'http://vk-mock.local';
const SESSION_ID = '5ec9e5e8-aaaa-bbbb-cccc-ddddeeeeeeee'; // valid VK uuid

let originalFetch: typeof globalThis.fetch;
interface FetchCall {
  url: string;
  init?: RequestInit;
}
let fetchCalls: FetchCall[] = [];
let fetchResponses: Map<string, () => Response> = new Map();

function stubFetch(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    fetchCalls.push({ url, init });
    const handler = fetchResponses.get(url);
    if (handler) return Promise.resolve(handler());
    return Promise.resolve(new Response('not stubbed', { status: 500 }));
  }) as typeof globalThis.fetch;
}

function restoreFetch(): void {
  globalThis.fetch = originalFetch;
}

let vkDir: string;

beforeAll(() => {
  originalFetch = globalThis.fetch;
  vkDir = mkdtempSync(join(tmpdir(), 'agent-shell-vk-routes-'));
  // Set up the VK shard tree so `isVkSessionId` accepts SESSION_ID.
  const shard = SESSION_ID.slice(0, 2);
  const procsPath = join(vkDir, shard, SESSION_ID, 'processes');
  mkdirSync(procsPath, { recursive: true });
  writeFileSync(
    join(procsPath, 'fake.jsonl'),
    JSON.stringify({ Stdout: '' }) + '\n',
  );
});

afterAll(() => {
  restoreFetch();
  rmSync(vkDir, { recursive: true, force: true });
});

beforeEach(() => {
  stubFetch();
  fetchCalls = [];
  fetchResponses = new Map();
  process.env.AGENT_SHELL_VK_SESSION_DIR = vkDir;
  process.env.AGENT_SHELL_VK_API_BASE = VK_BASE;
  process.env.AGENT_SHELL_VK_LIVE_ENABLED = '1';
});

afterEach(() => {
  restoreFetch();
  delete process.env.AGENT_SHELL_VK_SESSION_DIR;
  delete process.env.AGENT_SHELL_VK_API_BASE;
  delete process.env.AGENT_SHELL_VK_LIVE_ENABLED;
});

describe('POST /api/vk-sessions/:id/follow-up', () => {
  it('proxies to VK /follow-up with executor from VK session', async () => {
    // Stub VK's GET /api/sessions/:id and POST /follow-up.
    fetchResponses.set(`${VK_BASE}/api/sessions/${SESSION_ID}`, () =>
      new Response(JSON.stringify({ data: { executor: 'CLAUDE_CODE' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    fetchResponses.set(`${VK_BASE}/api/sessions/${SESSION_ID}/follow-up`, () =>
      new Response(JSON.stringify({ data: { id: 'new-exec-id' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const app = buildRoutes();
    const res = await app.request(`/api/vk-sessions/${SESSION_ID}/follow-up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello vk' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; execution_id?: string };
    expect(body.ok).toBe(true);
    expect(body.execution_id).toBe('new-exec-id');
    // Upstream call captured.
    const followCall = fetchCalls.find((c) =>
      c.url.endsWith('/follow-up'),
    );
    expect(followCall).toBeDefined();
    const sent = JSON.parse(String(followCall?.init?.body ?? '{}')) as {
      prompt: string;
      executor_config: { executor: string };
    };
    expect(sent.prompt).toBe('hello vk');
    expect(sent.executor_config.executor).toBe('CLAUDE_CODE');
  });

  it('400s on empty text', async () => {
    const app = buildRoutes();
    const res = await app.request(`/api/vk-sessions/${SESSION_ID}/follow-up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    });
    expect(res.status).toBe(400);
  });

  it('503s when VK live is disabled', async () => {
    delete process.env.AGENT_SHELL_VK_LIVE_ENABLED;
    const app = buildRoutes();
    const res = await app.request(`/api/vk-sessions/${SESSION_ID}/follow-up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(res.status).toBe(503);
  });

  it('404s when the session id is not a known VK uuid', async () => {
    const app = buildRoutes();
    const res = await app.request(
      `/api/vk-sessions/00000000-0000-0000-0000-000000000000/follow-up`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'hello' }),
      },
    );
    expect(res.status).toBe(404);
  });

  it('502s when VK upstream rejects the follow-up', async () => {
    fetchResponses.set(`${VK_BASE}/api/sessions/${SESSION_ID}`, () =>
      new Response(JSON.stringify({ data: { executor: 'CLAUDE_CODE' } }), {
        status: 200,
      }),
    );
    fetchResponses.set(`${VK_BASE}/api/sessions/${SESSION_ID}/follow-up`, () =>
      new Response('boom', { status: 500 }),
    );
    const app = buildRoutes();
    const res = await app.request(`/api/vk-sessions/${SESSION_ID}/follow-up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(res.status).toBe(502);
  });
});

describe('POST /api/vk-approvals/:id/respond', () => {
  it('forwards approval response payload to VK and surfaces outcome', async () => {
    fetchResponses.set(`${VK_BASE}/api/approvals/approval-zz/respond`, () =>
      new Response(JSON.stringify({ data: { status: 'approved' } }), {
        status: 200,
      }),
    );
    const app = buildRoutes();
    const res = await app.request(`/api/vk-approvals/approval-zz/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        execution_process_id: 'exec-pid',
        status: { status: 'approved' },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; outcome: { status: string } };
    expect(body.ok).toBe(true);
    expect(body.outcome.status).toBe('approved');
    const upstream = fetchCalls.find((c) =>
      c.url.endsWith('/api/approvals/approval-zz/respond'),
    );
    expect(upstream).toBeDefined();
    const sent = JSON.parse(String(upstream?.init?.body ?? '{}')) as {
      execution_process_id: string;
      status: { status: string };
    };
    expect(sent.execution_process_id).toBe('exec-pid');
    expect(sent.status.status).toBe('approved');
  });

  it('400s when the body is empty', async () => {
    const app = buildRoutes();
    const res = await app.request(`/api/vk-approvals/approval-zz/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '',
    });
    expect(res.status).toBe(400);
  });

  it('503s when live is disabled', async () => {
    delete process.env.AGENT_SHELL_VK_LIVE_ENABLED;
    const app = buildRoutes();
    const res = await app.request(`/api/vk-approvals/approval-zz/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        execution_process_id: 'exec-pid',
        status: { status: 'approved' },
      }),
    });
    expect(res.status).toBe(503);
  });
});

describe('GET /api/sessions/:id (VK row + live availability)', () => {
  it('advertises vk_live_available=true when env is configured', async () => {
    const app = buildRoutes();
    const res = await app.request(`/api/sessions/${SESSION_ID}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      source?: string;
      vk_live_available?: boolean;
    };
    expect(body.source).toBe('vk');
    expect(body.vk_live_available).toBe(true);
  });

  it('reports vk_live_available=false when env is missing api base', async () => {
    delete process.env.AGENT_SHELL_VK_API_BASE;
    const app = buildRoutes();
    const res = await app.request(`/api/sessions/${SESSION_ID}`);
    const body = (await res.json()) as { vk_live_available?: boolean };
    expect(body.vk_live_available).toBe(false);
  });
});

// Suppress no-unused-vars warning for dirname import retention if linting
// re-orders.
void dirname;
