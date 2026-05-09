import { Hono } from 'hono';
import type { Context } from 'hono';
import { stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { env } from './env.ts';
import { openLog } from './log.ts';
import { LineBuffer, type LineParseResult } from './parser.ts';
import { spawnClaude } from './spawn.ts';
import {
  acquire,
  get,
  peek,
  release,
  touch,
  type Session,
} from './sessions.ts';
import { Emitter } from './agui.ts';
import { openSseChannel, type SseChannel } from './sse.ts';
import type { AgUiEvent, RunStarted } from '../shared/agui-types.ts';

export function buildRoutes(): Hono {
  const app = new Hono();

  // Channels that have been intentionally superseded by a newer
  // `GET /events`. The new `onReady` adds the prior channel to this set
  // BEFORE any await, so the prior `onClose` (which can race with the new
  // `onReady`'s replay-write and close-prev-await) can tell whether its
  // disconnect is a handover (skip the `channelLostMidTurn` flip) or a
  // genuine transport failure (set the flag). Members are GC'd along with
  // the channel, so this is bounded.
  const supersededChannels = new WeakSet<SseChannel>();

  app.get('/api/health', (c) =>
    c.json({ ok: true, version: env.version }),
  );

  app.post('/api/sessions', async (c) => {
    const body = await safeJson(c);
    const cwd = typeof body?.cwd === 'string' ? body.cwd : '';
    if (!cwd) return c.json({ error: 'cwd_required' }, 400);

    let isDir = false;
    try {
      isDir = (await stat(cwd)).isDirectory();
    } catch {
      // stat threw → path missing or unreadable → treat as not-found below.
    }
    if (!isDir) return c.json({ error: 'cwd_not_found', cwd }, 400);

    // Cheap pre-check (single-threaded JS makes this atomic enough for v0.1).
    const existing = peek();
    if (existing) {
      return c.json(
        { error: 'session_active', session_id: existing.id },
        409,
      );
    }

    // Probe an id, open log, then acquire. If acquire conflicts (concurrent
    // request beat us), drop the orphan log file and return 409.
    const provisionalId = randomUUID();
    const log = await openLog(provisionalId);
    const probe = acquire({ cwd, id: provisionalId, log });
    if (probe.kind === 'conflict') {
      await log.close();
      try {
        await unlink(log.path);
      } catch {
        /* ignore */
      }
      return c.json(
        { error: 'session_active', session_id: probe.existing.id },
        409,
      );
    }
    await log.append({
      kind: 'session_started',
      cwd,
      id: probe.session.id,
    });
    return c.json(
      { session_id: probe.session.id, cwd, status: probe.session.status },
      201,
    );
  });

  app.get('/api/sessions/:id', (c) => {
    const s = get(c.req.param('id'));
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    return c.json({
      session_id: s.id,
      cwd: s.cwd,
      status: s.status,
      currentRunId: s.currentRunId,
      lastActivityAt: s.lastActivityAt,
      logPath: s.log.path,
    });
  });

  app.get('/api/sessions/:id/events', (c) => {
    const s = get(c.req.param('id'));
    if (!s) return c.json({ error: 'session_not_found' }, 404);

    let myChannel: SseChannel | undefined;
    return openSseChannel(c, {
      async onReady(ch) {
        // Single-channel-per-session, with two ordering invariants the
        // new channel's wire MUST satisfy:
        //
        // (i)  First event on the new channel is the replay `RunStarted`
        //      (TD §3.2 + STORY-01 Scenario 4/5). Sending it BEFORE
        //      publishing `s.channel = ch` keeps the live sink pointed
        //      at `prev` while the replay is in flight, so a turn event
        //      firing during the replay can't beat it onto the wire.
        // (ii) The prior channel's `onClose` (which may fire concurrently
        //      with both the replay and the `await prev.close()` below)
        //      MUST NOT flip `channelLostMidTurn` — the disconnect is an
        //      intentional handover, not a transport failure. We
        //      synchronously mark `prev` as superseded BEFORE any await,
        //      and `onClose` checks that flag (in addition to the post-
        //      publication `s.channel !== myChannel` check, which only
        //      kicks in once the publication actually lands).
        //
        // Order: (0) mark prev superseded → (1) replay → (2) publish →
        // (3) close prev. All three async boundaries (steps 1/3) are
        // safe under the marker.
        const prev = s.channel && s.channel !== ch ? s.channel : undefined;
        if (prev) supersededChannels.add(prev);

        // Capture-and-clear the channel-lost flag *now*, before any
        // await — a racing `onClose` would itself check `superseded`
        // first, so it wouldn't re-arm the flag, but capturing here makes
        // the intent explicit and tolerant of future flag-flippers.
        const wasChannelLost = s.channelLostMidTurn;
        s.channelLostMidTurn = false;

        // (1) Replay onto `ch` directly. STORY-01 Scenario 4 seeds a
        // session-init id when no turn has run yet.
        const init: RunStarted = s.lastRunStarted ?? {
          type: 'RunStarted',
          threadId: s.id,
          runId: 'session-init',
        };
        if (!s.lastRunStarted) s.lastRunStarted = init;
        await ch.send(init);

        // VIB-108: replay the previous turn's terminal event so a fresh
        // client doesn't land in `isRunning = true` after a completed
        // turn. The runId guard keeps a stale terminal from being
        // replayed AHEAD of an in-flight turn whose own terminal event
        // is still pending — `lastRunStarted` points at the in-flight
        // runId, so the IDs differ and the guard skips the replay.
        if (s.lastTurn && s.lastTurn.runId === init.runId) {
          await ch.send(s.lastTurn.terminalEvent);
        }

        // STORY-01 Scenario 5: tell the reconnecting client it missed
        // deltas (we don't replay them in v0.1).
        if (wasChannelLost) {
          await ch.send({
            type: 'RunError',
            message: 'channel_lost',
            code: 'channel_lost',
          });
        }

        // (2) Publish — from now on, the sink routes live events to `ch`.
        s.channel = ch;
        myChannel = ch;

        // (3) Close `prev`. Its `onClose` sees `superseded === true` and
        // returns early — handover, not transport failure.
        if (prev) {
          try {
            await prev.close();
          } catch {
            /* ignore */
          }
        }
      },
      onClose() {
        if (myChannel && supersededChannels.has(myChannel)) return;
        // Belt-and-braces: a newer `GET /events` may have already
        // replaced `s.channel` (and marked us superseded; the WeakSet
        // check above is the primary guard). This second check covers
        // the boundary where the marker hasn't been set yet — i.e., the
        // new `onReady` hasn't run.
        if (s.channel !== myChannel) return;
        s.channel = undefined;
        if (s.status === 'running') s.channelLostMidTurn = true;
      },
    });
  });

  app.post('/api/sessions/:id/messages', async (c) => {
    const s = get(c.req.param('id'));
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    if (s.status !== 'ready') {
      return c.json({ error: 'session_busy', status: s.status }, 409);
    }
    const body = await safeJson(c);
    const text = typeof body?.text === 'string' ? body.text : '';
    if (!text) return c.json({ error: 'text_required' }, 400);

    const runId = `turn-${randomUUID()}`;
    s.status = 'running';
    s.currentRunId = runId;
    touch(s);
    await s.log.append({ kind: 'turn_started', runId, text });

    // Fire-and-forget consumer loop; route returns 202 immediately.
    void runTurn(s, text, runId).catch(async (err: unknown) => {
      await s.log
        .append({
          kind: 'turn_internal_error',
          runId,
          message: String(err),
        })
        .catch(() => undefined);
      s.status = 'failed';
      s.activeProc = undefined;
      s.currentRunId = undefined;
    });

    return c.json({ session_id: s.id, runId, status: 'running' }, 202);
  });

  app.post('/api/sessions/:id/cancel', async (c) => {
    const s = get(c.req.param('id'));
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    if (!s.activeProc) return c.json({ ok: true, status: s.status });
    s.cancelled = true;
    await s.log.append({
      kind: 'session_cancelled',
      runId: s.currentRunId,
    });
    // Cancel via the emitter so its state machine marks the turn as
    // finalised — that prevents a late `result` line from also emitting
    // `RunFinished{success}`. The emitter's sink writes to channel + log.
    s.emitter?.cancel();
    await s.activeProc.cancel();
    touch(s);
    return c.json({ ok: true });
  });

  app.delete('/api/sessions/:id', async (c) => {
    const s = get(c.req.param('id'));
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    await release(s.id);
    return c.json({ ok: true });
  });

  return app;
}

async function runTurn(
  s: Session,
  text: string,
  runId: string,
): Promise<void> {
  // Single sink writing every AG-UI event to BOTH the SSE channel (for the
  // live frontend) and the JSONL log (forensics + STORY-02 Scenario 7's
  // interleaved chronological order requirement). Shared between the
  // per-line `Emitter` and the route-layer cancel/RunStarted emissions.
  //
  // VIB-114: passively tally per-turn signals as events flow so a
  // synthetic `turn_summary` JSONL line can be appended at run-end. Pure
  // observation — no behavior change to the sink itself.
  let hadThinking = false;
  let hadToolCalls = false;
  let outputTextChars = 0;
  const assistantMessageIds = new Set<string>();
  const sink = (ev: AgUiEvent): void => {
    void s.log.append({ kind: 'agui_event', event: ev });
    void s.channel?.send(ev);
    // Tally for turn_summary. Track assistant message ids via Start so
    // TextMessageContent deltas for the user echo aren't counted.
    if (ev.type === 'TextMessageStart' && ev.role === 'assistant') {
      assistantMessageIds.add(ev.messageId);
    } else if (
      ev.type === 'TextMessageContent' &&
      assistantMessageIds.has(ev.messageId)
    ) {
      outputTextChars += ev.delta.length;
    } else if (ev.type === 'ToolCallStart') {
      hadToolCalls = true;
    } else if (ev.type === 'Custom' && ev.name === 'thinking') {
      hadThinking = true;
    } else if (ev.type === 'RunFinished' || ev.type === 'RunError') {
      // VIB-108: capture terminal event so SSE reconnect can replay it
      s.lastTurn = { runId, terminalEvent: ev };
    }
  };
  const emitter = new Emitter({ threadId: s.id, runId, sink });
  s.emitter = emitter;

  const runStarted: RunStarted = {
    type: 'RunStarted',
    threadId: s.id,
    runId,
  };
  s.lastRunStarted = runStarted;
  // The Emitter class doesn't synthesise RunStarted (TD §3.2 issues it on
  // session bind / turn start; the route owns that, the per-line state
  // machine doesn't). Push it via the shared sink so it lands in both
  // the channel and the log.
  sink(runStarted);

  // User-message AG-UI triple, emitted synchronously before spawn.
  const userMessageId = `u-${randomUUID()}`;
  sink({ type: 'TextMessageStart', messageId: userMessageId, role: 'user' });
  sink({ type: 'TextMessageContent', messageId: userMessageId, delta: text });
  sink({ type: 'TextMessageEnd', messageId: userMessageId });

  // Spawn + stream-iteration both run inside the guarded section. Any
  // throw from `spawnClaude` (bad CLAUDE_BIN, EACCES on cwd, etc.) OR
  // from the stdout `for await` (stream errored mid-turn) must surface
  // a `RunError` on the SSE channel and run cleanup — not escape silently
  // into the route's outer `.catch()` which only logs `turn_internal_error`.
  let proc: ReturnType<typeof spawnClaude> | undefined;
  let sawResultLine = false;
  let resultIsError = false;
  try {
    try {
      proc = spawnClaude({
        cwd: s.cwd,
        prompt: text,
        sessionId: s.id,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emitter.fail(`spawn_failed: ${message}`, 'spawn_failed');
      await s.log.append({
        kind: 'session_failed',
        runId,
        reason: 'spawn_failed',
        message,
      });
      resultIsError = true;
      throw err; // outer finally still runs for cleanup; the route's
      // `.catch()` re-logs but the SSE side is already finalised.
    }
    s.activeProc = proc;
    const buf = new LineBuffer();

    try {
      for await (const chunk of proc.stdout) {
        for (const r of buf.push(chunk)) {
          const seen = await handleLine(s, emitter, r);
          if (seen.result) sawResultLine = true;
          if (seen.error) resultIsError = true;
        }
      }
      for (const r of buf.flush()) {
        const seen = await handleLine(s, emitter, r);
        if (seen.result) sawResultLine = true;
        if (seen.error) resultIsError = true;
      }
    } catch (err) {
      // Stream errored mid-turn (broken pipe, fixture file ENOENT, etc).
      // Surface a `RunError` to the channel and let cleanup proceed.
      if (!s.cancelled) {
        const message = err instanceof Error ? err.message : String(err);
        emitter.fail(`stream_error: ${message}`, 'stream_error');
        await s.log.append({
          kind: 'session_failed',
          runId,
          reason: 'stream_error',
          message,
        });
        resultIsError = true;
      }
      // Don't rethrow — we've handled it; finally proceeds.
    }
    const exit = await proc.exited;
    // A non-zero exit caused by our own cancel is not a failure.
    if (exit.code !== 0 && !sawResultLine && !s.cancelled) {
      resultIsError = true;
      const tail = proc.stderrTail?.() ?? '';
      const message = tail
        ? `claude exited ${exit.code}: ${tail}`
        : `claude exited ${exit.code}`;
      // The emitter's own state machine is idempotent; calling `fail` here
      // produces a `RunError` event only if no terminal event was issued
      // by `handleResult` already.
      emitter.fail(message, `exit_${exit.code}`);
      await s.log.append({
        kind: 'session_failed',
        runId,
        exit_code: exit.code,
        stderr_tail: tail || undefined,
      });
    }
  } finally {
    proc?.dispose();
    s.activeProc = undefined;
    if (s.cancelled) {
      // Cancel route already emitted run_cancelled + RunFinished(cancelled).
      // Mark the emitter as finalised so a late `result` line can't double-
      // emit.
      s.status = 'ready';
      s.cancelled = false;
    } else {
      s.status = resultIsError ? 'failed' : 'ready';
    }
    s.currentRunId = undefined;
    s.emitter = undefined;
    touch(s);
    await s.log.append({ kind: 'turn_ended', runId, status: s.status });
    // VIB-114: per-turn observation line — lets `grep had_thinking
    // .sessions/<id>.jsonl` confirm the thinking path was exercised
    // without scrubbing every AG-UI event. Pure observation.
    await s.log.append({
      kind: 'turn_summary',
      runId,
      had_thinking: hadThinking,
      had_tool_calls: hadToolCalls,
      output_text_chars: outputTextChars,
    });
  }
}

async function handleLine(
  s: Session,
  emitter: Emitter,
  r: LineParseResult,
): Promise<{ result: boolean; error: boolean }> {
  if (r.kind === 'invalid') {
    await s.log.append({
      kind: 'cli_line_invalid',
      reason: r.reason,
      raw: r.raw.slice(0, 1024),
    });
    await s.log.append({
      kind: 'session_failed',
      reason: r.reason === 'oversize' ? 'line_oversize' : 'line_syntax',
    });
    emitter.fail(
      r.reason === 'oversize' ? 'line_oversize' : 'line_syntax',
      r.reason === 'oversize' ? 'line_oversize' : 'line_syntax',
    );
    return { result: false, error: true };
  }
  await s.log.append({ kind: 'cli_line', line: r.line });
  emitter.emit(r.line);
  if (r.line.type !== 'result') return { result: false, error: false };
  const isError =
    r.line.is_error === true ||
    (typeof r.line.subtype === 'string' && r.line.subtype !== 'success');
  if (isError) {
    await s.log.append({
      kind: 'session_failed',
      subtype: r.line.subtype,
      message:
        typeof r.line.result === 'string' ? r.line.result : undefined,
    });
  }
  return { result: true, error: isError };
}

async function safeJson(
  c: Context,
): Promise<Record<string, unknown> | undefined> {
  try {
    const v = (await c.req.json()) as unknown;
    return v && typeof v === 'object'
      ? (v as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
