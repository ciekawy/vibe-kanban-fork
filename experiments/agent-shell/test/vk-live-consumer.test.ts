// VIB-174 — unit tests for the VK live consumer's JsonPatch→AG-UI
// translation. Drives the pure `translateEntry` helper directly + uses
// a mock WebSocket to exercise the snapshot/delta wire pattern end-to-
// end without standing up a real VK backend.

import { describe, expect, it, beforeEach } from 'bun:test';
import {
  startVkLiveConsumer,
  translateEntry,
  type NormalizedEntry,
  type WebSocketLike,
  type WsConstructor,
} from '../server/vk-live-consumer.ts';
import type { AgUiEvent } from '../shared/agui-types.ts';

// ─── translateEntry (pure) ───────────────────────────────────────────────

describe('translateEntry', () => {
  const EXEC_ID = 'exec-aaaa-aaaa';

  it('maps user_message to a TextMessage triple with role=user', () => {
    const entry: NormalizedEntry = {
      entry_type: { type: 'user_message' },
      content: 'hello',
    };
    const events = translateEntry(entry, 0, EXEC_ID);
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'TextMessageContent',
      'TextMessageEnd',
    ]);
    const [start, content] = events as [
      { type: 'TextMessageStart'; messageId: string; role: string },
      { type: 'TextMessageContent'; delta: string },
    ];
    expect(start.role).toBe('user');
    expect(content.delta).toBe('hello');
  });

  it('maps assistant_message to a TextMessage triple with role=assistant', () => {
    const entry: NormalizedEntry = {
      entry_type: { type: 'assistant_message' },
      content: 'ack',
    };
    const events = translateEntry(entry, 1, EXEC_ID);
    const [start] = events as [{ type: 'TextMessageStart'; role: string }];
    expect(start.role).toBe('assistant');
  });

  it('maps thinking to Custom { name: "thinking" } wrapped in a host message', () => {
    const entry: NormalizedEntry = {
      entry_type: { type: 'thinking' },
      content: 'considering options',
    };
    const events = translateEntry(entry, 2, EXEC_ID);
    expect(events.map((e) => e.type)).toEqual([
      'TextMessageStart',
      'Custom',
      'TextMessageEnd',
    ]);
    const custom = events[1] as { type: 'Custom'; name: string; value: { messageId: string; delta: string } };
    expect(custom.name).toBe('thinking');
    expect(custom.value.delta).toBe('considering options');
  });

  it('maps tool_use to a ToolCall* sequence with stable id and pending_approval Custom event', () => {
    const entry: NormalizedEntry = {
      entry_type: {
        type: 'tool_use',
        tool_name: 'Bash',
        action_type: { action: 'command_run', command: 'ls -la' },
        status: { status: 'pending_approval', approval_id: 'approval-zz' },
      },
      content: '',
    };
    const events = translateEntry(entry, 3, EXEC_ID);
    const types = events.map((e) => e.type);
    expect(types).toContain('ToolCallStart');
    expect(types).toContain('ToolCallArgs');
    expect(types).toContain('ToolCallEnd');
    expect(types).toContain('Custom');
    const start = events.find((e) => e.type === 'ToolCallStart') as
      | { toolCallId: string; toolCallName: string }
      | undefined;
    expect(start?.toolCallId).toBe(`vk-live:${EXEC_ID}:tool:3`);
    expect(start?.toolCallName).toBe('Bash');
    const args = events.find((e) => e.type === 'ToolCallArgs') as
      | { delta: string }
      | undefined;
    const parsed = JSON.parse(args?.delta ?? '{}');
    expect(parsed.action_type.action).toBe('command_run');
    expect(parsed.status.status).toBe('pending_approval');
    const pending = events.find(
      (e) => e.type === 'Custom' && (e as { name: string }).name === 'vk_live_tool_pending_approval',
    ) as { value: { approvalId: string; toolCallId: string } } | undefined;
    expect(pending?.value.approvalId).toBe('approval-zz');
    expect(pending?.value.toolCallId).toBe(`vk-live:${EXEC_ID}:tool:3`);
  });

  it('maps token_usage_info to Custom { name: "context_usage" }', () => {
    const entry: NormalizedEntry = {
      entry_type: {
        type: 'token_usage_info',
        total_tokens: 1234,
        model_context_window: 200_000,
      },
      content: '',
    };
    const events = translateEntry(entry, 4, EXEC_ID);
    expect(events.length).toBe(1);
    const ev = events[0] as { type: 'Custom'; name: string; value: { total_tokens: number; model_context_window: number } };
    expect(ev.name).toBe('context_usage');
    expect(ev.value.total_tokens).toBe(1234);
    expect(ev.value.model_context_window).toBe(200_000);
  });

  it('maps error_message to RunError with vk_-prefixed code', () => {
    const entry: NormalizedEntry = {
      entry_type: { type: 'error_message', error_type: { type: 'other' } },
      content: 'boom',
    };
    const events = translateEntry(entry, 5, EXEC_ID);
    expect(events.length).toBe(1);
    const ev = events[0] as { type: 'RunError'; message: string; code?: string };
    expect(ev.type).toBe('RunError');
    expect(ev.message).toBe('boom');
    expect(ev.code).toBe('vk_other');
  });

  it('ignores system_message and loading variants (cosmetic)', () => {
    const sys: NormalizedEntry = { entry_type: { type: 'system_message' }, content: 'sys' };
    const load: NormalizedEntry = { entry_type: { type: 'loading' }, content: 'load' };
    expect(translateEntry(sys, 6, EXEC_ID)).toEqual([]);
    expect(translateEntry(load, 7, EXEC_ID)).toEqual([]);
  });
});

// ─── End-to-end: startVkLiveConsumer with a mock WebSocket ───────────────

// Minimal stub matching the `WebSocketLike` contract. Tests pump messages
// in by calling `triggerMessage` directly.
class MockWebSocket implements WebSocketLike {
  static instances: MockWebSocket[] = [];
  static byUrlSuffix(suffix: string): MockWebSocket | undefined {
    return MockWebSocket.instances.find((ws) => ws.url.endsWith(suffix));
  }

  readyState = 1;
  url: string;
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: { data: string }) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  onclose: ((ev: { code: number; reason: string }) => unknown) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    // Schedule an async "open" so listeners can attach.
    setTimeout(() => {
      this.onopen?.({} as Event);
    }, 0);
  }

  send(_data: string): void {
    /* not used in v0.2 */
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: 'test' });
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

const SESSION_ID = 'session-aaaa-aaaa';
const VK_BASE = 'http://localhost:3000';

describe('startVkLiveConsumer', () => {
  beforeEach(() => {
    MockWebSocket.instances.length = 0;
  });

  it('emits RunStarted on attach + opens lifecycle and approvals WS', () => {
    const sink: AgUiEvent[] = [];
    const ctl = startVkLiveConsumer({
      vkApiBase: VK_BASE,
      sessionId: SESSION_ID,
      sink: (ev) => sink.push(ev),
      webSocketCtor: MockWebSocket as unknown as WsConstructor,
    });
    // Synchronous side-effects: RunStarted emitted + two WS opened.
    expect(sink.length).toBe(1);
    expect(sink[0]).toMatchObject({ type: 'RunStarted', threadId: SESSION_ID });
    expect(MockWebSocket.instances.length).toBe(2);
    const urls = MockWebSocket.instances.map((ws) => ws.url);
    expect(urls.some((u) => u.includes('/execution-processes/stream/session/ws?session_id='))).toBe(true);
    expect(urls.some((u) => u.includes('/approvals/stream/ws'))).toBe(true);
    ctl.close();
  });

  it('binds to current exec from lifecycle WS + translates normalized snapshot', () => {
    const sink: AgUiEvent[] = [];
    const ctl = startVkLiveConsumer({
      vkApiBase: VK_BASE,
      sessionId: SESSION_ID,
      sink: (ev) => sink.push(ev),
      webSocketCtor: MockWebSocket as unknown as WsConstructor,
    });
    sink.length = 0; // drop the bootstrap RunStarted
    const lifecycle = MockWebSocket.byUrlSuffix(`session_id=${SESSION_ID}`)!;
    expect(lifecycle).toBeDefined();
    // Snapshot: a single CodingAgent exec process for the session.
    lifecycle.triggerMessage({
      JsonPatch: [
        {
          op: 'replace',
          path: '/execution_processes',
          value: {
            'exec-pid': {
              id: 'exec-pid',
              session_id: SESSION_ID,
              run_reason: 'CodingAgent',
              created_at: '2026-05-16T00:00:00Z',
            },
          },
        },
      ],
    });
    // After binding, a normalized-logs WS opens. Push a 1-entry snapshot.
    const norm = MockWebSocket.byUrlSuffix('/execution-processes/exec-pid/normalized-logs/ws');
    expect(norm).toBeDefined();
    norm!.triggerMessage({
      JsonPatch: [
        {
          op: 'replace',
          path: '/entries',
          value: [
            {
              entry_type: { type: 'user_message' },
              content: 'first',
            },
            {
              entry_type: { type: 'assistant_message' },
              content: 'reply',
            },
          ],
        },
      ],
    });
    // Expected: vk_live_exec_bound Custom + two text-triple sequences.
    const types = sink.map((e) => e.type);
    expect(types).toContain('Custom');
    expect(types.filter((t) => t === 'TextMessageStart').length).toBe(2);
    expect(ctl.entriesEmitted()).toBe(2);
    ctl.close();
  });

  it('emits status-update Custom on tool_use status replace', () => {
    const sink: AgUiEvent[] = [];
    const ctl = startVkLiveConsumer({
      vkApiBase: VK_BASE,
      sessionId: SESSION_ID,
      sink: (ev) => sink.push(ev),
      webSocketCtor: MockWebSocket as unknown as WsConstructor,
    });
    const lifecycle = MockWebSocket.byUrlSuffix(`session_id=${SESSION_ID}`)!;
    lifecycle.triggerMessage({
      JsonPatch: [
        {
          op: 'replace',
          path: '/execution_processes',
          value: {
            'exec-pid': {
              id: 'exec-pid',
              session_id: SESSION_ID,
              run_reason: 'CodingAgent',
              created_at: '2026-05-16T00:00:00Z',
            },
          },
        },
      ],
    });
    const norm = MockWebSocket.byUrlSuffix('/execution-processes/exec-pid/normalized-logs/ws')!;
    norm.triggerMessage({
      JsonPatch: [
        {
          op: 'replace',
          path: '/entries',
          value: [
            {
              entry_type: {
                type: 'tool_use',
                tool_name: 'Bash',
                action_type: { action: 'command_run', command: 'ls' },
                status: { status: 'pending_approval', approval_id: 'apv-1' },
              },
              content: '',
            },
          ],
        },
      ],
    });
    sink.length = 0;
    // Now flip status: PendingApproval → Created (approved).
    norm.triggerMessage({
      JsonPatch: [
        {
          op: 'replace',
          path: '/entries/0',
          value: {
            entry_type: {
              type: 'tool_use',
              tool_name: 'Bash',
              action_type: { action: 'command_run', command: 'ls' },
              status: { status: 'created' },
            },
            content: '',
          },
        },
      ],
    });
    const customNames = sink
      .filter((e) => e.type === 'Custom')
      .map((e) => (e as { name: string }).name);
    expect(customNames).toContain('vk_live_tool_status');
    expect(customNames).toContain('vk_live_approval_resolved');
    ctl.close();
  });

  it('tracks pending approvals from approvals WS and exposes them via controller', () => {
    const sink: AgUiEvent[] = [];
    const ctl = startVkLiveConsumer({
      vkApiBase: VK_BASE,
      sessionId: SESSION_ID,
      sink: (ev) => sink.push(ev),
      webSocketCtor: MockWebSocket as unknown as WsConstructor,
    });
    const approvals = MockWebSocket.byUrlSuffix('/approvals/stream/ws')!;
    approvals.triggerMessage({
      JsonPatch: [
        {
          op: 'replace',
          path: '/pending',
          value: {
            'apv-1': {
              id: 'apv-1',
              tool_name: 'Bash',
              execution_process_id: 'exec-pid',
              created_at: '2026-05-16T00:00:00Z',
              timeout_at: '2026-05-16T10:00:00Z',
            },
          },
        },
      ],
    });
    expect(ctl.pendingApprovals().length).toBe(1);
    expect(ctl.pendingApprovals()[0]?.id).toBe('apv-1');
    // Snapshot Custom event emitted.
    const snap = sink.find(
      (e) => e.type === 'Custom' && (e as { name: string }).name === 'vk_live_approvals_snapshot',
    );
    expect(snap).toBeDefined();
    // Remove via op:remove.
    approvals.triggerMessage({
      JsonPatch: [{ op: 'remove', path: '/pending/apv-1' }],
    });
    expect(ctl.pendingApprovals().length).toBe(0);
    ctl.close();
  });

  it('close() emits RunFinished + tears down WS handles', () => {
    const sink: AgUiEvent[] = [];
    const ctl = startVkLiveConsumer({
      vkApiBase: VK_BASE,
      sessionId: SESSION_ID,
      sink: (ev) => sink.push(ev),
      webSocketCtor: MockWebSocket as unknown as WsConstructor,
    });
    ctl.close();
    expect(sink[sink.length - 1]).toMatchObject({
      type: 'RunFinished',
      outcome: { type: 'success' },
    });
    // close is idempotent.
    ctl.close();
    // No extra RunFinished emitted.
    expect(sink.filter((e) => e.type === 'RunFinished').length).toBe(1);
  });
});
