// VIB-169 — Mailbox subsystem (substrate).
//
// Replaces VIB-151's flat `pendingMessages` queue with a sender-tagged
// envelope (`InboundMessage`) plus per-source FIFO buckets and a
// weighted round-robin drain at turn boundaries. Spec source-of-truth:
// `.holicode/specs/agent-shell/spike-a2a-coordination-design.md` §§3-5.
//
// Scope boundary (issue body, VIB-169):
//   • In-scope: envelope, backpressure (peer quota / total cap /
//     scheduler coalesce), weighted RR drain, EnqueueAck, mailbox
//     snapshot, `mailbox_drained` Custom event payload shaping.
//   • Out of scope: peer-agent async callback (VIB-170), scheduler
//     refactor (VIB-171), mailbox UI (VIB-172), mid-turn tool-boundary
//     injection (VIB-173).

import { randomUUID } from 'node:crypto';

export type SenderKind = 'user' | 'agent' | 'scheduler' | 'system';

// Drain weights (per `spike-a2a-coordination-design.md` §4.4). User
// drains twice per round-robin cycle so a chatty peer can't starve a
// typing user. `system` is included for completeness; it shares the
// agent/scheduler weight tier.
export const DRAIN_WEIGHTS: Readonly<Record<SenderKind, number>> = {
  user: 2,
  agent: 1,
  scheduler: 1,
  system: 1,
};

// Drain order WITHIN one weighted-RR cycle. User first so the LLM sees
// the human's voice ahead of peer / scheduler messages even when the
// per-cycle weight is the same (Erlang-style per-source FIFO; cross-
// source ordering is the responsibility of this ordering choice).
const DRAIN_ORDER: readonly SenderKind[] = [
  'user',
  'agent',
  'scheduler',
  'system',
];

export interface InboundMessage {
  // Server-assigned. `pending-<uuid>` so the on-wire prefix matches what
  // VIB-151 emitted before this refactor (web reducer matches the same id).
  id: string;
  source: SenderKind;
  text: string;
  ts: number; // ms epoch
  // Present iff `source === 'agent'`. From the caller's A2A front matter
  // when the peer arrives via the substrate; used downstream by VIB-170
  // to address sender-targeted callbacks.
  fromSessionId?: string;
  invocationId?: string;
  // Present iff `source === 'scheduler'`. Identifies the wake-up rule for
  // coalescing (latest-wins per rule).
  schedulerRuleId?: string;
  // Hint reserved for VIB-173 (mid-turn override). Not acted on here.
  priority?: 'normal' | 'high';
}

export type EnqueueRejectReason =
  | 'mailbox_full'
  | 'sender_quota_exceeded'
  | 'text_required'
  | 'invalid_source'
  | 'agent_requires_from_session_id'
  | 'scheduler_requires_rule_id';

export type EnqueueAck =
  | {
      status: 'queued';
      id: string;
      ts: number;
      position: number;
      // Set iff a scheduler enqueue replaced a same-`schedulerRuleId`
      // entry (latest-wins coalesce). The peer / scheduler can correlate
      // its prior id to know the replacement landed.
      replacedId?: string;
    }
  | {
      status: 'rejected';
      reason: EnqueueRejectReason;
      // For compat with the existing web client which surfaces
      // `body.error` on non-2xx — see useAgentShellRuntime.submitPending.
      error: EnqueueRejectReason;
      retryAfterMs?: number;
    };

export interface MailboxConfig {
  peerQuota: number;
  totalCap: number;
}

// Read env-driven config on each call so tests can mutate `process.env`
// in `beforeEach` without re-importing the module (mirrors `env.ts`).
export function mailboxConfig(): MailboxConfig {
  return {
    peerQuota: readPositiveInt(
      process.env.AGENT_SHELL_MAILBOX_PEER_QUOTA,
      3,
    ),
    totalCap: readPositiveInt(
      process.env.AGENT_SHELL_MAILBOX_TOTAL_CAP,
      50,
    ),
  };
}

function readPositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) return fallback;
  return n;
}

// Shape of the body POST /pending accepts. `text` is required; everything
// else is optional. `source` defaults to `'user'` so VIB-151's existing
// client (which posts `{ text }`) continues to work unchanged.
export interface EnqueueInput {
  text: string;
  source?: SenderKind;
  fromSessionId?: string;
  invocationId?: string;
  schedulerRuleId?: string;
  priority?: 'normal' | 'high';
}

const VALID_SOURCES: ReadonlySet<SenderKind> = new Set([
  'user',
  'agent',
  'scheduler',
  'system',
]);

// Enqueue an InboundMessage into the supplied mailbox array. Returns a
// structured ack — the route layer maps it to the HTTP status code +
// emits AG-UI events as appropriate. Pure-ish: mutates `mailbox` in
// place but does NO side effects (no log writes, no SSE sends) so the
// unit tests can exercise it directly.
//
// Source field is REQUIRED on the input — the route layer's
// `parseEnqueueInput` defaults missing `source` to `'user'` so callers
// posting `{ text }` only (the VIB-151 happy path) keep working. The
// enqueue function itself treats `undefined` source as an invalid
// envelope: callers must pass an explicit `SenderKind` so this layer
// is the single point of enforcement.
export function enqueue(
  mailbox: InboundMessage[],
  input: EnqueueInput,
  config: MailboxConfig = mailboxConfig(),
): EnqueueAck {
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) {
    return {
      status: 'rejected',
      reason: 'text_required',
      error: 'text_required',
    };
  }
  // Strict source validation. `undefined` (omitted by direct callers
  // such as unit tests OR by a `{ text }`-only HTTP body) defaults to
  // `'user'` for ergonomics. Anything else not in the allow-list is
  // rejected with `invalid_source` — no silent coercion of unknown
  // strings to 'user' (that bypass used to let peer/scheduler floods
  // masquerade as the unbounded user lane; VIB-169 round-1 finding #1).
  // The HTTP parser intentionally preserves unknown source strings so
  // they reach this check instead of being silently dropped.
  const source: SenderKind = input.source ?? 'user';
  if (!VALID_SOURCES.has(source)) {
    return {
      status: 'rejected',
      reason: 'invalid_source',
      error: 'invalid_source',
    };
  }

  // Per-source correlated-field requirements (spike §4.12). Without these
  // the source-tagged decisions downstream (per-peer quota, scheduler
  // coalesce, peer-targeted ack callbacks in VIB-170, delete-ownership
  // checks) cannot do their job — so refuse the envelope upfront rather
  // than admit it into an under-accounted limbo. VIB-169 round-1 review
  // finding #2.
  if (source === 'agent' && !input.fromSessionId) {
    return {
      status: 'rejected',
      reason: 'agent_requires_from_session_id',
      error: 'agent_requires_from_session_id',
    };
  }
  if (source === 'scheduler' && !input.schedulerRuleId) {
    return {
      status: 'rejected',
      reason: 'scheduler_requires_rule_id',
      error: 'scheduler_requires_rule_id',
    };
  }

  // Scheduler coalesce (latest-wins per `schedulerRuleId`). Happens BEFORE
  // backpressure checks because a replacement doesn't grow the queue.
  let replacedId: string | undefined;
  if (source === 'scheduler') {
    const idx = mailbox.findIndex(
      (m) =>
        m.source === 'scheduler' &&
        m.schedulerRuleId === input.schedulerRuleId,
    );
    if (idx >= 0) {
      replacedId = mailbox[idx]!.id;
      mailbox.splice(idx, 1);
    }
  }

  // Per-peer quota (agent lane). Counted by `fromSessionId` (already
  // required above for the agent source).
  if (source === 'agent') {
    const current = mailbox.filter(
      (m) =>
        m.source === 'agent' && m.fromSessionId === input.fromSessionId,
    ).length;
    if (current >= config.peerQuota) {
      return {
        status: 'rejected',
        reason: 'sender_quota_exceeded',
        error: 'sender_quota_exceeded',
      };
    }
  }

  // Total cap. User lane is exempt — throttling the human is
  // unacceptable per spike §4.5 ("User lane: unbounded"). All other
  // sources (agent / scheduler / system) count against the cap.
  if (source !== 'user' && mailbox.length >= config.totalCap) {
    return {
      status: 'rejected',
      reason: 'mailbox_full',
      error: 'mailbox_full',
    };
  }

  const id = `pending-${randomUUID()}`;
  const ts = Date.now();
  const msg: InboundMessage = {
    id,
    source,
    text,
    ts,
    ...(input.fromSessionId ? { fromSessionId: input.fromSessionId } : {}),
    ...(input.invocationId ? { invocationId: input.invocationId } : {}),
    ...(input.schedulerRuleId
      ? { schedulerRuleId: input.schedulerRuleId }
      : {}),
    ...(input.priority ? { priority: input.priority } : {}),
  };
  mailbox.push(msg);
  return {
    status: 'queued',
    id,
    ts,
    position: mailbox.length,
    ...(replacedId ? { replacedId } : {}),
  };
}

// Cancel by id. Returns the removed entry, or undefined if absent.
// Idempotent at the route layer (the DELETE handler returns `removed:
// false` rather than 404 — double-click on the banner button is a no-op).
export function cancel(
  mailbox: InboundMessage[],
  id: string,
): InboundMessage | undefined {
  const idx = mailbox.findIndex((m) => m.id === id);
  if (idx < 0) return undefined;
  const [removed] = mailbox.splice(idx, 1);
  return removed;
}

// Drain ALL entries with weighted round-robin ordering per §4.4. Within
// one drain cycle the mailbox is fully emptied — multiple cycles are run
// until every per-source bucket is empty. This preserves the VIB-151
// "one new turn per drain" behavior (all drained messages flow into a
// single composite prompt; the drain order only determines the in-prompt
// order of the entries).
//
// Algorithm (verbose for clarity):
//   1. Split the input into per-source FIFO buckets.
//   2. Round-robin over DRAIN_ORDER, taking up to `DRAIN_WEIGHTS[src]`
//      from each bucket per cycle.
//   3. Stop when every bucket is empty (or when a cycle takes nothing —
//      a safety guard against malformed weights).
//
// Property used by tests: ordering preserved within each source bucket
// (Erlang-style per-source FIFO), cross-source order follows the weight
// pattern.
export function drain(mailbox: InboundMessage[]): InboundMessage[] {
  const buckets: Record<SenderKind, InboundMessage[]> = {
    user: [],
    agent: [],
    scheduler: [],
    system: [],
  };
  for (const m of mailbox) buckets[m.source].push(m);
  const out: InboundMessage[] = [];
  // Safety: explicit cycle counter cap = mailbox.length + 1 so a buggy
  // weights table can't infinite-loop. With the documented weights the
  // worst case is mailbox.length cycles (1 entry per cycle).
  const maxCycles = mailbox.length + 1;
  for (let cycle = 0; cycle < maxCycles; cycle += 1) {
    let took = false;
    for (const src of DRAIN_ORDER) {
      const weight = DRAIN_WEIGHTS[src];
      for (let i = 0; i < weight && buckets[src].length > 0; i += 1) {
        out.push(buckets[src].shift()!);
        took = true;
      }
    }
    if (!took) break;
  }
  return out;
}

// Snapshot for `GET /api/sessions/:id/mailbox`. Returns a shallow copy
// of the array so route consumers (response serialization) can't mutate
// the live session record.
export function snapshot(mailbox: InboundMessage[]): InboundMessage[] {
  return mailbox.slice();
}

// Build the source-tagged prompt prefix for a single drained entry.
// Used by `runTurnLoop` to assemble the composite next-turn text from
// the weighted-RR-ordered drained list. Mirrors VIB-151's
// `[USER MID-TURN] <ISO8601> <text>` format for the user lane; extends
// to agent/scheduler/system with attribution sub-tags per spike §4.6.
export function promptPrefix(msg: InboundMessage): string {
  const iso = new Date(msg.ts).toISOString();
  switch (msg.source) {
    case 'user':
      return `[USER MID-TURN] ${iso} ${msg.text}`;
    case 'agent': {
      const attrib = formatAgentAttribution(msg);
      return `[AGENT MID-TURN${attrib}] ${iso} ${msg.text}`;
    }
    case 'scheduler': {
      const rule = msg.schedulerRuleId
        ? ` rule=${msg.schedulerRuleId}`
        : '';
      return `[SCHEDULER WAKE${rule}] ${iso} ${msg.text}`;
    }
    case 'system':
      return `[SYSTEM MID-TURN] ${iso} ${msg.text}`;
  }
}

function formatAgentAttribution(msg: InboundMessage): string {
  if (msg.fromSessionId && msg.invocationId) {
    return ` from=${msg.fromSessionId}:${msg.invocationId}`;
  }
  if (msg.fromSessionId) return ` from=${msg.fromSessionId}`;
  return '';
}
