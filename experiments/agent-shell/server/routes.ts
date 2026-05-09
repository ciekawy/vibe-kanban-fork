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

export function buildRoutes(): Hono {
  const app = new Hono();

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
    await s.activeProc.cancel();
    // The runTurn finally block will reset status to 'ready' (it observes
    // s.cancelled) and clear activeProc / currentRunId.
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
  const proc = spawnClaude({
    cwd: s.cwd,
    prompt: text,
    sessionId: s.id,
  });
  s.activeProc = proc;
  const buf = new LineBuffer();
  let sawResultLine = false;
  let resultIsError = false;

  try {
    for await (const chunk of proc.stdout) {
      for (const r of buf.push(chunk)) {
        const seen = await handleLine(s, r);
        if (seen.result) sawResultLine = true;
        if (seen.error) resultIsError = true;
      }
    }
    for (const r of buf.flush()) {
      const seen = await handleLine(s, r);
      if (seen.result) sawResultLine = true;
      if (seen.error) resultIsError = true;
    }
    const exit = await proc.exited;
    // A non-zero exit caused by our own cancel is not a failure.
    if (exit.code !== 0 && !sawResultLine && !s.cancelled) {
      resultIsError = true;
      await s.log.append({
        kind: 'session_failed',
        runId,
        exit_code: exit.code,
      });
    }
  } finally {
    proc.dispose();
    s.activeProc = undefined;
    if (s.cancelled) {
      s.status = 'ready';
      s.cancelled = false;
    } else {
      s.status = resultIsError ? 'failed' : 'ready';
    }
    s.currentRunId = undefined;
    touch(s);
    await s.log.append({ kind: 'turn_ended', runId, status: s.status });
  }
}

async function handleLine(
  s: Session,
  r: LineParseResult,
): Promise<{ result: boolean; error: boolean }> {
  if (r.kind === 'invalid') {
    // Per TD §3.2 / §4.1, an unparseable line is a run-error condition. We
    // log the offender, mark the turn as errored, but keep draining the
    // stream so subsequent log entries land for forensics. T3 will surface
    // this via an AG-UI `RunError` event.
    await s.log.append({
      kind: 'cli_line_invalid',
      reason: r.reason,
      raw: r.raw.slice(0, 1024),
    });
    await s.log.append({
      kind: 'session_failed',
      reason: r.reason === 'oversize' ? 'line_oversize' : 'line_syntax',
    });
    return { result: false, error: true };
  }
  await s.log.append({ kind: 'cli_line', line: r.line });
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
