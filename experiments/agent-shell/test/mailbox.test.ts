import { afterEach, describe, expect, it } from 'bun:test';
import {
  DRAIN_WEIGHTS,
  cancel,
  drain,
  enqueue,
  mailboxConfig,
  promptPrefix,
  snapshot,
  type InboundMessage,
  type MailboxConfig,
} from '../server/mailbox.ts';

const CONFIG_DEFAULT: MailboxConfig = { peerQuota: 3, totalCap: 50 };

afterEach(() => {
  delete process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA;
  delete process.env.AGENT_SHELL_MAILBOX_TOTAL_CAP;
});

describe('mailbox.enqueue (VIB-169)', () => {
  it('returns queued + assigns pending-<uuid> id with positive position', () => {
    const mb: InboundMessage[] = [];
    const ack = enqueue(mb, { text: 'hi' }, CONFIG_DEFAULT);
    expect(ack.status).toBe('queued');
    if (ack.status !== 'queued') return;
    expect(ack.id).toMatch(/^pending-[0-9a-f-]{36}$/);
    expect(ack.ts).toBeGreaterThan(0);
    expect(ack.position).toBe(1);
    expect(mb.length).toBe(1);
    expect(mb[0]!.source).toBe('user');
  });

  it('trims whitespace from text; rejects whitespace-only text', () => {
    const mb: InboundMessage[] = [];
    const ack1 = enqueue(mb, { text: '  hi   ' }, CONFIG_DEFAULT);
    expect(ack1.status).toBe('queued');
    if (ack1.status === 'queued') expect(mb[0]!.text).toBe('hi');
    const ack2 = enqueue(mb, { text: '   ' }, CONFIG_DEFAULT);
    expect(ack2.status).toBe('rejected');
    if (ack2.status === 'rejected') expect(ack2.reason).toBe('text_required');
  });

  it('rejects an unknown source value', () => {
    const mb: InboundMessage[] = [];
    const ack = enqueue(
      mb,
      // Force-cast bypasses TS at the boundary so we can test the runtime
      // validation independently of the parser.
      { text: 'hi', source: 'cron' as unknown as 'user' },
      CONFIG_DEFAULT,
    );
    expect(ack.status).toBe('rejected');
    if (ack.status === 'rejected') expect(ack.reason).toBe('invalid_source');
  });

  // VIB-169 round-1 review finding #2 — agent / scheduler envelopes must
  // include their correlated identity so downstream code (quota counting,
  // scheduler coalesce, peer-targeted ack callbacks in VIB-170, ownership
  // checks on delete) can do its job. Anonymous non-user senders are
  // rejected at the enqueue boundary rather than admitted into an
  // under-accounted limbo.
  it('rejects agent source without fromSessionId', () => {
    const mb: InboundMessage[] = [];
    const ack = enqueue(mb, { text: 'q', source: 'agent' }, CONFIG_DEFAULT);
    expect(ack.status).toBe('rejected');
    if (ack.status === 'rejected') {
      expect(ack.reason).toBe('agent_requires_from_session_id');
      expect(ack.error).toBe('agent_requires_from_session_id');
    }
  });

  it('rejects scheduler source without schedulerRuleId', () => {
    const mb: InboundMessage[] = [];
    const ack = enqueue(
      mb,
      { text: 'wake', source: 'scheduler' },
      CONFIG_DEFAULT,
    );
    expect(ack.status).toBe('rejected');
    if (ack.status === 'rejected') {
      expect(ack.reason).toBe('scheduler_requires_rule_id');
      expect(ack.error).toBe('scheduler_requires_rule_id');
    }
  });

  it('agent: rejects sender_quota_exceeded once peerQuota is reached for one fromSessionId', () => {
    const mb: InboundMessage[] = [];
    const cfg: MailboxConfig = { peerQuota: 2, totalCap: 50 };
    for (let i = 0; i < 2; i += 1) {
      const ack = enqueue(
        mb,
        { text: `q${i}`, source: 'agent', fromSessionId: 'peerB' },
        cfg,
      );
      expect(ack.status).toBe('queued');
    }
    const third = enqueue(
      mb,
      { text: 'q3', source: 'agent', fromSessionId: 'peerB' },
      cfg,
    );
    expect(third.status).toBe('rejected');
    if (third.status === 'rejected') {
      expect(third.reason).toBe('sender_quota_exceeded');
      expect(third.error).toBe('sender_quota_exceeded');
    }
    // Different peer still admitted (per-peer counter, not global).
    const otherPeer = enqueue(
      mb,
      { text: 'q4', source: 'agent', fromSessionId: 'peerC' },
      cfg,
    );
    expect(otherPeer.status).toBe('queued');
  });

  it('total cap: rejects mailbox_full beyond cap for non-user enqueues; user lane is exempt', () => {
    const mb: InboundMessage[] = [];
    const cfg: MailboxConfig = { peerQuota: 100, totalCap: 3 };
    // Fill the cap with agents.
    for (let i = 0; i < 3; i += 1) {
      const ack = enqueue(
        mb,
        { text: `q${i}`, source: 'agent', fromSessionId: `peer-${i}` },
        cfg,
      );
      expect(ack.status).toBe('queued');
    }
    const overflow = enqueue(
      mb,
      { text: 'q4', source: 'agent', fromSessionId: 'peer-4' },
      cfg,
    );
    expect(overflow.status).toBe('rejected');
    if (overflow.status === 'rejected') expect(overflow.reason).toBe('mailbox_full');
    // User still allowed even when at/over cap.
    const userOverflow = enqueue(mb, { text: 'urgent' }, cfg);
    expect(userOverflow.status).toBe('queued');
    expect(mb.length).toBe(4);
  });

  it('scheduler: coalesces same schedulerRuleId (latest-wins), surfacing replacedId', () => {
    const mb: InboundMessage[] = [];
    const first = enqueue(
      mb,
      { text: 'wake1', source: 'scheduler', schedulerRuleId: 'R1' },
      CONFIG_DEFAULT,
    );
    expect(first.status).toBe('queued');
    if (first.status !== 'queued') return;
    const second = enqueue(
      mb,
      { text: 'wake2', source: 'scheduler', schedulerRuleId: 'R1' },
      CONFIG_DEFAULT,
    );
    expect(second.status).toBe('queued');
    if (second.status === 'queued') {
      expect(second.replacedId).toBe(first.id);
    }
    expect(mb.length).toBe(1);
    expect(mb[0]!.text).toBe('wake2');
    // Different ruleId stacks normally.
    const otherRule = enqueue(
      mb,
      { text: 'wake-other', source: 'scheduler', schedulerRuleId: 'R2' },
      CONFIG_DEFAULT,
    );
    expect(otherRule.status).toBe('queued');
    expect(mb.length).toBe(2);
  });
});

describe('mailbox.drain (VIB-169 — weighted round-robin)', () => {
  // Acceptance criterion from the issue body:
  //   "queue with [agent, user, user, scheduler, agent] drains as
  //    [user, user, agent, scheduler, agent]"
  it('drains [agent, user, user, scheduler, agent] as [user, user, agent, scheduler, agent]', () => {
    const ts = 1_700_000_000_000;
    const mb: InboundMessage[] = [
      { id: 'a1', source: 'agent', text: 'A1', ts },
      { id: 'u1', source: 'user', text: 'U1', ts: ts + 1 },
      { id: 'u2', source: 'user', text: 'U2', ts: ts + 2 },
      { id: 's1', source: 'scheduler', text: 'S1', ts: ts + 3 },
      { id: 'a2', source: 'agent', text: 'A2', ts: ts + 4 },
    ];
    const ordered = drain(mb).map((m) => m.id);
    expect(ordered).toEqual(['u1', 'u2', 'a1', 's1', 'a2']);
  });

  it('preserves per-source FIFO order within each bucket', () => {
    const ts = 1_700_000_000_000;
    const mb: InboundMessage[] = [
      { id: 'u1', source: 'user', text: 'U1', ts },
      { id: 'u2', source: 'user', text: 'U2', ts: ts + 1 },
      { id: 'u3', source: 'user', text: 'U3', ts: ts + 2 },
      { id: 'a1', source: 'agent', text: 'A1', ts: ts + 3 },
      { id: 'a2', source: 'agent', text: 'A2', ts: ts + 4 },
    ];
    const ordered = drain(mb).map((m) => m.id);
    // Cycle 1: 2 users (u1, u2), 1 agent (a1) → [u1, u2, a1]
    // Cycle 2: 1 user (u3), 1 agent (a2) → [u3, a2]
    expect(ordered).toEqual(['u1', 'u2', 'a1', 'u3', 'a2']);
  });

  it('handles single-source mailboxes (user-only) as straight FIFO', () => {
    const mb: InboundMessage[] = [
      { id: 'u1', source: 'user', text: 'U1', ts: 1 },
      { id: 'u2', source: 'user', text: 'U2', ts: 2 },
      { id: 'u3', source: 'user', text: 'U3', ts: 3 },
    ];
    const ordered = drain(mb).map((m) => m.id);
    expect(ordered).toEqual(['u1', 'u2', 'u3']);
  });

  it('returns empty array for empty mailbox', () => {
    expect(drain([])).toEqual([]);
  });

  it('weights match the documented constants', () => {
    expect(DRAIN_WEIGHTS).toEqual({
      user: 2,
      agent: 1,
      scheduler: 1,
      system: 1,
    });
  });
});

describe('mailbox.cancel + mailbox.snapshot (VIB-169)', () => {
  it('cancel removes by id; missing id returns undefined', () => {
    const mb: InboundMessage[] = [
      { id: 'a', source: 'user', text: 'A', ts: 1 },
      { id: 'b', source: 'user', text: 'B', ts: 2 },
    ];
    expect(cancel(mb, 'b')?.id).toBe('b');
    expect(mb.map((m) => m.id)).toEqual(['a']);
    expect(cancel(mb, 'missing')).toBeUndefined();
  });

  it('snapshot returns a shallow copy (caller mutations do not affect live list)', () => {
    const mb: InboundMessage[] = [
      { id: 'a', source: 'user', text: 'A', ts: 1 },
    ];
    const snap = snapshot(mb);
    snap.push({ id: 'rogue', source: 'user', text: 'X', ts: 2 });
    expect(mb.length).toBe(1);
  });
});

describe('mailbox.promptPrefix (VIB-169 — source-tagged prefix)', () => {
  it('user → [USER MID-TURN] <ISO> <text>', () => {
    const out = promptPrefix({
      id: 'u',
      source: 'user',
      text: 'hello',
      ts: Date.UTC(2026, 4, 16, 13, 42, 18),
    });
    expect(out).toBe('[USER MID-TURN] 2026-05-16T13:42:18.000Z hello');
  });

  it('agent → includes from=<sessionId>:<invocationId> when both present', () => {
    const out = promptPrefix({
      id: 'a',
      source: 'agent',
      text: 'q',
      ts: Date.UTC(2026, 4, 16, 13, 42, 19),
      fromSessionId: 'B',
      invocationId: 'Iv1',
    });
    expect(out).toBe(
      '[AGENT MID-TURN from=B:Iv1] 2026-05-16T13:42:19.000Z q',
    );
  });

  it('agent → omits attribution when fromSessionId missing', () => {
    const out = promptPrefix({
      id: 'a',
      source: 'agent',
      text: 'q',
      ts: Date.UTC(2026, 4, 16, 13, 42, 19),
    });
    expect(out).toBe('[AGENT MID-TURN] 2026-05-16T13:42:19.000Z q');
  });

  it('scheduler → includes rule=<ruleId> when present', () => {
    const out = promptPrefix({
      id: 's',
      source: 'scheduler',
      text: 'wake',
      ts: Date.UTC(2026, 4, 16, 13, 43, 0),
      schedulerRuleId: 'R1',
    });
    expect(out).toBe(
      '[SCHEDULER WAKE rule=R1] 2026-05-16T13:43:00.000Z wake',
    );
  });
});

describe('mailbox.mailboxConfig (VIB-169 — env reads)', () => {
  it('falls back to defaults (peer=3 / cap=50) on missing env', () => {
    expect(mailboxConfig()).toEqual({ peerQuota: 3, totalCap: 50 });
  });

  it('reads positive integer overrides from AGENT_SHELL_MAILBOX_* env', () => {
    process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA = '5';
    process.env.AGENT_SHELL_MAILBOX_TOTAL_CAP = '200';
    expect(mailboxConfig()).toEqual({ peerQuota: 5, totalCap: 200 });
  });

  it('ignores non-positive / non-integer / non-numeric values (fail-soft)', () => {
    process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA = '0';
    expect(mailboxConfig().peerQuota).toBe(3);
    process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA = '-1';
    expect(mailboxConfig().peerQuota).toBe(3);
    process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA = '1.5';
    expect(mailboxConfig().peerQuota).toBe(3);
    process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA = 'abc';
    expect(mailboxConfig().peerQuota).toBe(3);
  });
});
