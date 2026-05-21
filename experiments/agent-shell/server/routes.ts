import { Hono } from 'hono';
import type { Context } from 'hono';
import { appendFile, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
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
import {
  cancel as mailboxCancel,
  drain as mailboxDrain,
  enqueue as mailboxEnqueue,
  mailboxConfig,
  promptPrefix,
  snapshot as mailboxSnapshot,
  type EnqueueInput,
  type InboundMessage,
  type SenderKind,
} from './mailbox.ts';
import { Emitter } from './agui.ts';
import { contextWindowFor } from './context-usage.ts';
import { openSseChannel, type SseChannel } from './sse.ts';
import { getVkSession, isVkSessionId, listVkSessions } from './vk-sessions.ts';
import { replayVkSession } from './vk-replay.ts';
import { startVkLiveConsumer } from './vk-live-consumer.ts';
import {
  isSupportedExecutor,
  listExecutors,
  type ExecutorName,
} from './executor-registry.ts';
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

  // VIB-197 — registry for the executor picker UI. Returns dynamic
  // installed-status + per-executor models. The endpoint is cached at
  // the binary-detection layer (process lifetime); a page reload
  // forces a fresh stat round-trip via a server restart, which is the
  // intended cadence for "I just installed codex, refresh the picker".
  app.get('/api/executors', async (c) => {
    const executors = await listExecutors();
    return c.json({ executors });
  });

  app.post('/api/sessions', async (c) => {
    const body = await safeJson(c);
    const cwd = typeof body?.cwd === 'string' ? body.cwd : '';
    if (!cwd) return c.json({ error: 'cwd_required' }, 400);

    // VIB-197 — resolve the per-session executor. Body wins; env is the
    // fallback default (preserves the legacy "AGENT_SHELL_EXECUTOR=agy
    // bun run dev" workflow for fresh sessions where the picker hasn't
    // posted a choice). An explicit unsupported value (e.g. `codex`
    // before VIB-195 lands) is a hard 400 so the picker UI surfaces a
    // clear error rather than silently downgrading.
    let executor: ExecutorName;
    if (body && 'executor' in body && body.executor !== undefined) {
      if (!isSupportedExecutor(body.executor)) {
        return c.json(
          {
            error: 'executor_not_supported',
            executor: String(body.executor),
          },
          400,
        );
      }
      executor = body.executor;
    } else {
      executor = env.executor;
    }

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
    const probe = acquire({ cwd, id: provisionalId, log, executor });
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
      // VIB-197 — pin the executor on the forensic JSONL so a
      // reload-restore reads it back without inspecting the in-memory
      // record. Carries through the existing replay path unchanged
      // (the picker UI also reads it from the GET /api/sessions/:id
      // response below).
      executor: probe.session.executor,
    });
    return c.json(
      {
        session_id: probe.session.id,
        cwd,
        status: probe.session.status,
        executor: probe.session.executor,
      },
      201,
    );
  });

  app.get('/api/sessions', async (c) => {
    // VIB-119 — enumerate session JSONL files in `env.sessionDir` for the
    // session-picker UI. Read-only; never loads full transcripts. Each
    // file is parsed for `session_started` (cwd + start time),
    // `turn_summary` count (introduced by VIB-114), terminal `turn_ended`
    // status, and a `session_released` marker. The active in-memory
    // session (if any) overrides its disk-derived row with live status +
    // `lastActivityAt` so `running` shows up correctly.
    //
    // VIB-137 — when `env.vkSessionDir` is set, also enumerate the VK
    // install's `sessions/` tree and merge those rows in with
    // `source: 'vk'` (read-only). Native rows are tagged `source: 'native'`.
    const limit = clampLimit(c.req.query('limit'));
    const offset = clampOffset(c.req.query('offset'));

    const summaries: SessionSummary[] = [];

    let entries: string[];
    try {
      entries = await readdir(env.sessionDir);
    } catch {
      // Directory doesn't exist (no sessions ever created on this host)
      // → fall through to the VK merge below. ENOENT is the expected
      // "fresh install" path; any other readdir failure also surfaces
      // as an empty native list rather than a 500 because the picker
      // UI can degrade gracefully.
      entries = [];
    }

    await Promise.all(
      entries.map(async (entry) => {
        if (!entry.endsWith('.jsonl')) return;
        const id = entry.slice(0, -'.jsonl'.length);
        const path = join(env.sessionDir, entry);
        const summary = await summarizeSessionFile(path, id);
        if (summary) summaries.push(summary);
      }),
    );

    // Live override — if the active session is in this list, replace its
    // disk-derived status with the in-memory truth (status flips between
    // `ready` and `running` mid-turn) and use the more current
    // `lastActivityAt`. The disk file is appended-to as the turn
    // progresses, but `touch()` updates the in-memory tick more eagerly.
    const live = peek();
    if (live) {
      const idx = summaries.findIndex((s) => s.id === live.id);
      if (idx >= 0) {
        const existing = summaries[idx];
        if (existing) {
          summaries[idx] = {
            ...existing,
            status: live.status,
            last_active_at: live.lastActivityAt,
          };
        }
      }
    }

    // VIB-137 — VK session enumeration. We append after the native list
    // and rely on the shared `last_active_at desc` sort to interleave;
    // the native and VK dirs are independent so the chance of a UUID
    // collision is astronomical. CODEX VIB-137 R1 flagged that the
    // single-keyed `id` API is still inconsistent if it ever happens —
    // GET would return two rows with the same id while POST /messages
    // hits the native `get(id)` first and never reaches the read-only
    // 403 branch. We resolve it the cheap way: deduplicate at the GET
    // layer (native wins). Then the read-only contract is honored
    // because no colliding VK row is ever exposed.
    if (env.vkSessionDir) {
      const nativeIds = new Set(summaries.map((s) => s.id));
      const vk = await listVkSessions(env.vkSessionDir, env.vkDbPath);
      for (const v of vk) {
        if (nativeIds.has(v.id)) continue;
        summaries.push(v);
      }
    }

    summaries.sort((a, b) => b.last_active_at - a.last_active_at);
    return c.json(summaries.slice(offset, offset + limit));
  });

  app.get('/api/sessions/:id', async (c) => {
    const id = c.req.param('id');
    const s = get(id);
    if (s) {
      // VIB-149 — surface the most-recent rename for live sessions by
      // tail-reading the on-disk JSONL (cheap; the log is small for a
      // single session). Falls back to undefined when the session has
      // not been renamed.
      const liveName = await readLatestSessionName(s.log.path);
      return c.json({
        session_id: s.id,
        cwd: s.cwd,
        status: s.status,
        // VIB-197 — surface the session's executor so the UI can render
        // the badge for both live (this branch) and disk-only sessions
        // (the fallback summary path further down).
        executor: s.executor,
        currentRunId: s.currentRunId,
        lastActivityAt: s.lastActivityAt,
        logPath: s.log.path,
        ...(liveName ? { name: liveName } : {}),
      });
    }
    // Not in memory — try disk. Released sessions are valid restore targets
    // for the session picker (read-only history replay via ?replay=true on
    // the /events route).
    const diskPath = join(env.sessionDir, `${id}.jsonl`);
    const summary = await summarizeSessionFile(diskPath, id);
    if (summary) {
      return c.json({
        session_id: summary.id,
        cwd: summary.cwd,
        status: summary.status,
        // VIB-197 — surface the executor pinned at session-creation time.
        // `executor` defaults to `claude` when the JSONL was created
        // pre-VIB-197 (legacy sessions had no executor field); the
        // summarizer's coalesce mirrors this.
        executor: summary.executor,
        currentRunId: null,
        lastActivityAt: summary.last_active_at,
        logPath: diskPath,
        ...(summary.name ? { name: summary.name } : {}),
      });
    }
    // VIB-141 — VK fallback. POST `/messages` already distinguishes
    // VK-imported ids from unknown ones (403 vs 404); without this branch
    // GET would 404 a VK row clicked in the picker because the JSONL lives
    // under `env.vkSessionDir`, not `env.sessionDir`. Mirror the row shape
    // produced by `listVkSessions` (read-only, `source: 'vk'`).
    if (env.vkSessionDir) {
      const vk = await getVkSession(env.vkSessionDir, id, env.vkDbPath);
      if (vk) {
        return c.json({
          session_id: vk.id,
          // VIB-185 — surface resolved title so the picker and any
          // header chrome that fetches `/api/sessions/:id` (rename
          // dialog, breadcrumb, etc.) see the same label as the list.
          name: vk.name,
          cwd: vk.cwd,
          status: vk.status,
          source: vk.source,
          currentRunId: null,
          lastActivityAt: vk.last_active_at,
          // VIB-174 — advertise live-mode capability so the client can
          // decide whether to enable the live SSE subscription. The
          // client uses `vk_live_available` to flip the composer into
          // "VK follow-up" mode (POST proxied to VK REST) instead of
          // local Claude spawn.
          vk_live_available: env.vkLiveEnabled && !!env.vkApiBase,
        });
      }
    }
    return c.json({ error: 'session_not_found' }, 404);
  });

  // VIB-159 — handler is async so we can `await isVkSessionId(...)` before
  // branching into VK vs native disk replay. The earlier sync version
  // worked because every branch produced a `Response` synchronously
  // (`openSseChannel` returns immediately and runs `onReady` lazily).
  app.get('/api/sessions/:id/events', async (c) => {
    const id = c.req.param('id');
    const s = get(id);

    // Session not in memory — serve read-only history replay from disk.
    // This is the path the session picker uses for released sessions.
    // After emitting all historical events we send a synthetic RunFinished
    // so the client reducer lands in a non-running state, then close the
    // channel. The EventSource will attempt a reconnect; the reconnect
    // (without ?replay=true) falls into the same branch and sends a minimal
    // RunStarted+RunFinished so the client stays in a stable ready state.
    if (!s) {
      // VIB-159 — VK branch comes BEFORE native disk replay. A VK uuid
      // would never collide with `<id>.jsonl` under env.sessionDir
      // (different directories, astronomical UUID-collision odds), but
      // checking VK first is also semantically correct: a request for a
      // VK uuid that we didn't recognise as VK would silently degrade
      // into the native "empty replay" path and look like a healthy
      // session with no history. Honouring `?replay=true` here matches
      // the native branch so the frontend hook's replay/warm-reconnect
      // dichotomy carries through.
      if (env.vkSessionDir && (await isVkSessionId(env.vkSessionDir, id))) {
        const wantsReplay = c.req.query('replay') === 'true';
        // VIB-174 — live mode kicks in when the feature flag is on AND
        // the VK API base is configured AND the client asked for it via
        // `?vk-live=true`. The query param lets the frontend pick per-
        // connect: the first connect (?replay=true) wants the snapshot
        // closed cleanly; the live binding opens on a subsequent
        // dedicated `?vk-live=true` connect that stays open.
        const wantsLive =
          env.vkLiveEnabled &&
          !!env.vkApiBase &&
          c.req.query('vk-live') === 'true';
        const vkDir = env.vkSessionDir;
        // Holds the live consumer controller across onReady/onClose so a
        // channel teardown (client disconnect, server shutdown) releases
        // the upstream WS handles cleanly.
        let liveCtl: { close: () => void } | undefined;
        return openSseChannel(c, {
          async onReady(ch) {
            if (wantsReplay) {
              let count = 0;
              for await (const ev of replayVkSession(vkDir, id)) {
                if (ch.closed) break;
                await ch.send(ev);
                count += 1;
              }
              // Mirror the native `Custom { name: 'replay_complete' }`
              // sentinel so the frontend hook flips out of replay mode
              // and a reconnect uses the warm path (no full re-replay).
              if (!ch.closed) {
                await ch.send({
                  type: 'Custom',
                  name: 'replay_complete',
                  value: { count },
                });
              }
              // Live mode + replay-request: after the snapshot lands,
              // keep the channel open and attach the live consumer so
              // the client sees live deltas without a second connect.
              if (wantsLive && !ch.closed && env.vkApiBase) {
                liveCtl = startVkLiveConsumer({
                  vkApiBase: env.vkApiBase,
                  sessionId: id,
                  sink: (ev) => {
                    void ch.send(ev);
                  },
                });
                return; // leave channel open for live binding
              }
            } else if (wantsLive) {
              // Live-only path: no historical replay; attach immediately.
              if (!ch.closed && env.vkApiBase) {
                liveCtl = startVkLiveConsumer({
                  vkApiBase: env.vkApiBase,
                  sessionId: id,
                  sink: (ev) => {
                    void ch.send(ev);
                  },
                });
                return; // leave channel open for live binding
              }
            } else if (!ch.closed) {
              // Warm-reconnect path: minimal terminal pair so the
              // reducer stays ready without re-feeding the full
              // (non-idempotent) replay stream.
              const runId = 'vk-replay-terminal';
              await ch.send({ type: 'RunStarted', threadId: id, runId });
              await ch.send({
                type: 'RunFinished',
                runId,
                outcome: { type: 'success' },
              });
            }
            ch.close();
          },
          onClose() {
            // Live-mode teardown — release the upstream WS handles when
            // the SSE channel goes away. No-op for replay/warm paths.
            liveCtl?.close();
            liveCtl = undefined;
          },
        });
      }
      const diskPath = join(env.sessionDir, `${id}.jsonl`);
      const wantsReplay = c.req.query('replay') === 'true';
      return openSseChannel(c, {
        async onReady(ch) {
          let count = 0;
          if (wantsReplay) {
            const historical = await readHistoricalAguiEvents(diskPath);
            for (const ev of historical) {
              if (ch.closed) break;
              await ch.send(ev);
              count += 1;
            }
          }
          // Mirror the in-memory + VK branches: emit the
          // `replay_complete` sentinel so the frontend flips out of
          // replay mode. Without this, the SSE close triggers the
          // browser's auto-reconnect → fresh `?replay=true` request →
          // full re-replay → loop (~1s cadence). Fixes the released-
          // session reload-loop bug.
          if (!ch.closed) {
            await ch.send({
              type: 'Custom',
              name: 'replay_complete',
              value: { count },
            });
          }
          // Synthetic terminal so the reducer ends in a stable ready state.
          if (!ch.closed) {
            const runId = 'disk-restore-terminal';
            await ch.send({ type: 'RunStarted', threadId: id, runId });
            await ch.send({ type: 'RunFinished', runId, outcome: { type: 'success' } });
          }
          ch.close();
        },
        onClose() { /* read-only — no live tail to clean up */ },
      });
    }

    // VIB-129 — full history replay is gated by `?replay=true`. Without
    // it, the route falls through to the VIB-108 minimal-replay path
    // (`RunStarted` + matching `lastTurn.terminalEvent` + `channel_lost`
    // when applicable). The frontend hook sends `?replay=true` ONLY on
    // the initial mount of a fresh runtime instance; reconnects within
    // the same hook lifecycle (transient SSE drop → backoff) skip it
    // because the reducer state is already populated and re-feeding
    // would duplicate `TextMessageContent` / `ToolCallStart` (which are
    // NOT idempotent — only `TextMessageStart` is, per VIB-102 Rule 6).
    const wantsReplay = c.req.query('replay') === 'true';

    let myChannel: SseChannel | undefined;
    return openSseChannel(c, {
      async onReady(ch) {
        // Single-channel-per-session ordering invariants the new
        // channel's wire MUST satisfy:
        //
        // (i)  The replay (whether full-history or VIB-108 minimal)
        //      precedes the live tail. We snapshot/emit under the
        //      `superseded` marker so a racing turn-event firing
        //      during replay still routes to the OLD channel (or is
        //      dropped if the OLD channel is gone) — the new channel
        //      sees a coherent replay-then-live sequence, not an
        //      interleave.
        // (ii) The prior channel's `onClose` (which may fire
        //      concurrently with both the replay and the
        //      `await prev.close()` below) MUST NOT flip
        //      `channelLostMidTurn` — the disconnect is an intentional
        //      handover, not a transport failure. We synchronously
        //      mark `prev` as superseded BEFORE any await, and
        //      `onClose` checks that flag (plus the post-publication
        //      `s.channel !== myChannel` check, which only kicks in
        //      once the publication actually lands).
        //
        // Order: (0) mark prev superseded → (1) replay → (2) publish
        // → (3) close prev.
        const prev = s.channel && s.channel !== ch ? s.channel : undefined;
        if (prev) supersededChannels.add(prev);

        // Capture-and-clear the channel-lost flag *now*, before any
        // await.
        const wasChannelLost = s.channelLostMidTurn;
        s.channelLostMidTurn = false;

        // VIB-129 — try full history replay if requested. Treat the
        // empty result as a fall-through signal: a session whose JSONL
        // is missing (deleted/truncated externally) or whose log has
        // simply not yet emitted any agui_event lines should land on
        // the VIB-108 minimal-replay path so the reducer still gets
        // the in-memory `lastRunStarted` + matching `lastTurn` (which
        // reflect the true completed state, including a terminal that
        // ends `isRunning = true` correctly).
        let didFullReplay = false;
        let historicalCount = 0;
        if (wantsReplay) {
          const historical = await readHistoricalAguiEvents(s.log.path);
          if (historical.length > 0) {
            for (const ev of historical) {
              if (ch.closed) break;
              await ch.send(ev);
            }
            didFullReplay = true;
            historicalCount = historical.length;
          }
        }

        if (!didFullReplay) {
          // VIB-108 minimal-replay path. STORY-01 Scenario 4 seeds a
          // `session-init` id when no turn has run yet so the reducer's
          // carve-out lands the composer in `Ready` (not `(creating…)`).
          const init: RunStarted = s.lastRunStarted ?? {
            type: 'RunStarted',
            threadId: s.id,
            runId: 'session-init',
          };
          if (!s.lastRunStarted) s.lastRunStarted = init;
          await ch.send(init);

          // VIB-108: replay the previous turn's terminal event so a
          // fresh client doesn't land in `isRunning = true` after a
          // completed turn. The runId guard prevents replaying a stale
          // terminal AHEAD of an in-flight turn whose own terminal is
          // pending — `lastRunStarted` points at the in-flight runId,
          // so the IDs differ and the guard skips the replay.
          if (s.lastTurn && s.lastTurn.runId === init.runId) {
            await ch.send(s.lastTurn.terminalEvent);
          }

          // STORY-01 Scenario 5: tell the reconnecting client it
          // missed deltas. Only emitted on the warm-reconnect path
          // (no `?replay=true`); the cold-restore path (with
          // `?replay=true`) suppresses it because the replay covered
          // history. We detect the warm path by `!wantsReplay` here
          // — the empty-history-under-?replay=true case ALSO lands in
          // this branch (didFullReplay = false) but `wantsReplay` is
          // still true, so the suppression applies and the
          // not-yet-existing channel_lost flag would be a spurious
          // error after the cold-restore VIB-108 fallback.
          if (wasChannelLost && !wantsReplay) {
            await ch.send({
              type: 'RunError',
              message: 'channel_lost',
              code: 'channel_lost',
            });
          }
        }

        // VIB-129 R2 — emit a `replay_complete` sentinel at the END of
        // the replay phase (whether full-history or VIB-108 fallback)
        // whenever `?replay=true` was requested. The frontend hook
        // ONLY flips into warm-reconnect mode (no `?replay=true`)
        // after observing this sentinel — so a connection that drops
        // mid-replay retries with `?replay=true` again and the client
        // reconstructs the full transcript instead of being stranded
        // in a partial state. Internal protocol marker; the reducer
        // intentionally ignores Custom events with unknown names
        // (per `applyAgUiEvent` Rule for Custom — see reducer.ts).
        if (wantsReplay && !ch.closed) {
          await ch.send({
            type: 'Custom',
            name: 'replay_complete',
            value: { count: didFullReplay ? historicalCount : 0 },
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
    const id = c.req.param('id');
    const s = get(id);
    if (!s) {
      // VIB-137 — distinguish a VK-imported (read-only) id from a truly
      // unknown one so the UI can surface a clear "this session is
      // read-only" error rather than a generic 404.
      if (env.vkSessionDir && (await isVkSessionId(env.vkSessionDir, id))) {
        return c.json({ error: 'session_read_only', source: 'vk' }, 403);
      }
      return c.json({ error: 'session_not_found' }, 404);
    }
    if (s.status !== 'ready') {
      return c.json({ error: 'session_busy', status: s.status }, 409);
    }
    // VIB-151 R1 — refuse during the synchronous lock window spanning
    // a pending-drain (between `runTurn`'s finally setting status='ready'
    // and the wrapper flipping it back to 'running' for the drained
    // turn). Without this, a POST landing in that window slips through
    // and starts a second `runTurnLoop` concurrently with the drain.
    if (s.drainInProgress) {
      return c.json({ error: 'session_busy', status: 'running' }, 409);
    }
    const body = await safeJson(c);
    const text = typeof body?.text === 'string' ? body.text : '';
    if (!text) return c.json({ error: 'text_required' }, 400);

    // VIB-136 — per-turn overrides for `--model` / `--effort`.
    // `parseTurnOverrides` is exported from this module so the unit
    // tests can prove forwarding semantics without round-tripping
    // through the route + spawn-line log (which gives a synthetic
    // argv in fixture mode). Round-1 review fix.
    const { model, effort } = parseTurnOverrides(body);

    const runId = `turn-${randomUUID()}`;
    s.status = 'running';
    s.currentRunId = runId;
    touch(s);
    await s.log.append({ kind: 'turn_started', runId, text });

    // Fire-and-forget turn loop. The wrapper drains `s.mailbox` at each
    // successful turn boundary (VIB-151 / VIB-169) using weighted round-
    // robin across per-source FIFO buckets; the route returns 202
    // immediately so the client sees a "running" state on the initial
    // POST and observes drain transitions purely via SSE events.
    void runTurnLoop(s, text, runId, { model, effort }).catch(
      async (err: unknown) => {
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
      },
    );

    return c.json({ session_id: s.id, runId, status: 'running' }, 202);
  });

  // VIB-169 — POST a mid-turn message into the session mailbox. Accepted
  // when a turn is in flight (`status === 'running'`) OR while the
  // session is in the deterministic drain window between turns
  // (`drainInProgress === true` — set in `runTurn`'s finally when a
  // successful turn has queued entries to drain; cleared in
  // `runTurnLoop` after the next turn's status flip). Without the
  // drain-window admit, peer/scheduler senders that race the boundary
  // get 409'd at exactly the handoff this substrate exists to smooth.
  // The body extends VIB-151's `{ text }` shape with optional sender
  // attribution (`source`, `fromSessionId`, `invocationId`,
  // `schedulerRuleId`, `priority`) — `source` defaults to `'user'` so
  // the existing composer keeps working unchanged. The response is
  // `EnqueueAck`: `{ status: 'queued' | 'rejected', ... }`.
  // VIB-169 round-1 review finding #3.
  app.post('/api/sessions/:id/pending', async (c) => {
    const id = c.req.param('id');
    const s = get(id);
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    if (s.status !== 'running' && !s.drainInProgress) {
      // No running turn AND no in-flight drain → there's no boundary
      // to drain at. The client should retry via `POST /messages` once
      // it sees `RunFinished`.
      return c.json({ error: 'no_running_turn', status: s.status }, 409);
    }
    const body = await safeJson(c);
    const input = parseEnqueueInput(body);
    const ack = mailboxEnqueue(s.mailbox, input, mailboxConfig());
    if (ack.status === 'rejected') {
      // Map the rejection reason to a sensible HTTP status. The ack body
      // carries both `reason` (new substrate shape) and `error` (kept as
      // an alias for the legacy composer surface which reads
      // `body.error`).
      const httpStatus = rejectStatusFor(ack.reason);
      return c.json(ack, httpStatus);
    }
    touch(s);
    // VIB-151 — wire-level MidTurn lifecycle event. Kept on the existing
    // shape (no required `source` field) so the web reducer (VIB-172
    // territory) continues to apply unchanged. VIB-172 will extend the
    // event with source attribution.
    const enqueued = s.mailbox[s.mailbox.length - 1]!;
    await emitMidTurnEvent(s, {
      type: 'MidTurnPending',
      pendingId: enqueued.id,
      text: enqueued.text,
      ts: enqueued.ts,
    });
    return c.json(ack, 202);
  });

  // VIB-151 — cancel a pending mid-turn entry before the boundary drain.
  // Idempotent: a missing id returns `{removed: false}` rather than 404 so
  // a double-click on the banner's Cancel button doesn't surface an error.
  // After the drain has already fired (MidTurnDelivered observed), the
  // entry no longer exists and the cancel becomes a no-op the same way.
  app.delete('/api/sessions/:id/pending/:pendingId', async (c) => {
    const id = c.req.param('id');
    const pendingId = c.req.param('pendingId');
    const s = get(id);
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    const removed = mailboxCancel(s.mailbox, pendingId);
    if (!removed) return c.json({ ok: true, removed: false });
    touch(s);
    await emitMidTurnEvent(s, {
      type: 'MidTurnCanceled',
      pendingId,
    });
    return c.json({ ok: true, removed: true });
  });

  // VIB-169 — GET current mailbox state. Read-only snapshot used by the
  // (future, VIB-172) UI cold-start fetch and by debugging clients. The
  // primary feed remains the SSE `MidTurnPending` / `MidTurnCanceled` /
  // `MidTurnDelivered` events + the `mailbox_drained` Custom event;
  // this route is the cold-load entry point.
  app.get('/api/sessions/:id/mailbox', (c) => {
    const id = c.req.param('id');
    const s = get(id);
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    return c.json({
      session_id: s.id,
      entries: mailboxSnapshot(s.mailbox),
    });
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

  // VIB-174 — Live VK co-drive: POST a follow-up turn to the VK session.
  // Mirrors `POST /api/sessions/:id/messages` for native sessions but
  // proxies to VK's `POST /api/sessions/:id/follow-up`. The client sends
  // `{ text }`; we resolve the session's executor (via VK's `GET
  // /api/sessions/:id`) and synthesise a minimal `executor_config`.
  // The endpoint is only enabled when `env.vkLiveEnabled` AND
  // `env.vkApiBase` are configured.
  app.post('/api/vk-sessions/:id/follow-up', async (c) => {
    if (!env.vkLiveEnabled || !env.vkApiBase) {
      return c.json({ error: 'vk_live_disabled' }, 503);
    }
    const id = c.req.param('id');
    if (!env.vkSessionDir || !(await isVkSessionId(env.vkSessionDir, id))) {
      return c.json({ error: 'vk_session_not_found' }, 404);
    }
    const body = await safeJson(c);
    const text =
      typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) return c.json({ error: 'text_required' }, 400);

    // Resolve the executor for this session via VK's REST. VK's
    // `GET /api/sessions/:id` returns the latest executor under
    // `executor` (e.g. "CLAUDE_CODE"). If absent (session never ran),
    // fall back to the client-provided executor in the request body,
    // and finally to CLAUDE_CODE as the dogfood default.
    let executor: string | undefined = undefined;
    try {
      const r = await fetch(`${env.vkApiBase}/api/sessions/${id}`);
      if (r.ok) {
        const sBody = (await r.json().catch(() => undefined)) as
          | { data?: { executor?: string | null } }
          | undefined;
        const ex = sBody?.data?.executor;
        if (typeof ex === 'string' && ex) executor = ex;
      }
    } catch {
      /* leave undefined; fall through to body / default */
    }
    if (!executor && typeof body?.executor === 'string' && body.executor) {
      executor = body.executor;
    }
    if (!executor) executor = 'CLAUDE_CODE';

    // VK's `CreateFollowUpAttempt` payload — minimal valid shape. The
    // optional fields (`variant`, `model_id`, etc.) inherit from VK's
    // configured defaults when absent; that's the right behaviour for
    // v0.2 since agent-shell doesn't (yet) own the executor selection
    // UI for VK live sessions.
    const followUpBody = {
      prompt: text,
      executor_config: { executor },
      retry_process_id: null,
      force_when_dirty: null,
      perform_git_reset: null,
    };

    try {
      const r = await fetch(
        `${env.vkApiBase}/api/sessions/${id}/follow-up`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(followUpBody),
        },
      );
      if (!r.ok) {
        const errText = await r.text().catch(() => '');
        return c.json(
          {
            error: 'vk_follow_up_failed',
            status: r.status,
            detail: errText.slice(0, 500),
          },
          502,
        );
      }
      const okBody = (await r.json().catch(() => undefined)) as
        | { data?: { id?: string } }
        | undefined;
      return c.json({ ok: true, execution_id: okBody?.data?.id });
    } catch (err) {
      return c.json(
        {
          error: 'vk_follow_up_request_failed',
          message: err instanceof Error ? err.message : String(err),
        },
        502,
      );
    }
  });

  // VIB-174 — Respond to a VK approval request. Proxies to VK's
  // `POST /api/approvals/{id}/respond`. The body shape mirrors VK's
  // `ApprovalResponse { execution_process_id, status: ApprovalOutcome }`.
  // Same gate as `/follow-up` — requires `vkLiveEnabled` + `vkApiBase`.
  app.post('/api/vk-approvals/:id/respond', async (c) => {
    if (!env.vkLiveEnabled || !env.vkApiBase) {
      return c.json({ error: 'vk_live_disabled' }, 503);
    }
    const approvalId = c.req.param('id');
    const body = await safeJson(c);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'body_required' }, 400);
    }
    // We don't re-validate the shape here — VK's route handler is the
    // authoritative validator. We forward as-is so the proxy is a thin
    // pass-through.
    try {
      const r = await fetch(
        `${env.vkApiBase}/api/approvals/${approvalId}/respond`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (!r.ok) {
        const errText = await r.text().catch(() => '');
        return c.json(
          {
            error: 'vk_approval_respond_failed',
            status: r.status,
            detail: errText.slice(0, 500),
          },
          502,
        );
      }
      const okBody = (await r.json().catch(() => undefined)) as
        | { data?: unknown }
        | undefined;
      return c.json({ ok: true, outcome: okBody?.data });
    } catch (err) {
      return c.json(
        {
          error: 'vk_approval_request_failed',
          message: err instanceof Error ? err.message : String(err),
        },
        502,
      );
    }
  });

  app.delete('/api/sessions/:id', async (c) => {
    const s = get(c.req.param('id'));
    if (!s) return c.json({ error: 'session_not_found' }, 404);
    await release(s.id);
    return c.json({ ok: true });
  });

  // VIB-149 — Rename a session. Validation: trimmed name, 1..MAX_NAME_LEN
  // chars (printable). The rename is append-only — we write a
  // `session_renamed` line to the JSONL log so the summarizer picks up
  // the latest name on next list. Works for both live sessions (open
  // log writer) and released sessions (we open a transient writer).
  app.patch('/api/sessions/:id', async (c) => {
    const id = c.req.param('id');
    const body = await safeJson(c);
    const rawName = body?.name;
    if (typeof rawName !== 'string') {
      return c.json({ error: 'name_required' }, 400);
    }
    const name = rawName.trim();
    if (!name) {
      return c.json({ error: 'name_required' }, 400);
    }
    if (name.length > MAX_SESSION_NAME_LEN) {
      return c.json(
        { error: 'name_too_long', max: MAX_SESSION_NAME_LEN },
        400,
      );
    }
    // Reject control characters (newlines etc.) to keep summaries clean.
    // (`no-control-regex` is silenced because the explicit purpose IS to
    // reject low-ascii control bytes.)
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001F\u007F]/.test(name)) {
      return c.json({ error: 'name_invalid_chars' }, 400);
    }
    const live = get(id);
    if (live) {
      await live.log.append({ kind: 'session_renamed', name });
      return c.json({ session_id: id, name });
    }
    // Released / disk-only path — append to the JSONL file. We must NOT
    // use `Bun.file(path).writer()` here: that opens with `O_WRONLY |
    // O_CREAT` at position 0, which overwrites the existing
    // `session_started` line and corrupts the file. `appendFile` opens
    // with `O_APPEND` and is the safe primitive for "tack a line on the
    // end of an existing JSONL". (See `openLog` in `server/log.ts` — it
    // uses `writer()` legitimately because the path is always a fresh
    // UUID with no pre-existing bytes; position-0 IS the start.)
    const diskPath = join(env.sessionDir, `${id}.jsonl`);
    try {
      await stat(diskPath);
    } catch {
      return c.json({ error: 'session_not_found' }, 404);
    }
    try {
      await appendFile(
        diskPath,
        `${JSON.stringify({ t: Date.now(), kind: 'session_renamed', name })}\n`,
      );
    } catch (err) {
      return c.json(
        { error: `rename_failed: ${err instanceof Error ? err.message : String(err)}` },
        500,
      );
    }
    return c.json({ session_id: id, name });
  });

  return app;
}

export const MAX_SESSION_NAME_LEN = 100;

// VIB-136 — allow-lists shared with the UI selectors. Keeping these
// tracker-side (not env-side) makes the route the single point of
// validation for body fields, mirroring the existing `cwd` / `text`
// validation pattern. The UI's `<select>` constrains the menu but a
// hand-crafted POST could submit anything; the allow-list is the
// security boundary. `'off'` is the sentinel that drops `--effort` for
// the turn (see `buildClaudeArgv`).
export const ALLOWED_MODELS: ReadonlySet<string> = new Set([
  'claude-opus-4-7',
  'claude-sonnet-4-6',
  'claude-haiku-4-5-20251001',
]);
export const ALLOWED_EFFORTS: ReadonlySet<string> = new Set([
  'off',
  'low',
  'medium',
  'high',
]);

export interface TurnOverrides {
  model: string | undefined;
  effort: string | undefined;
}

// Pure body-to-overrides parser. Exported so the route's wiring can be
// asserted directly (round-1 review fix — fixture-mode spawn argv was
// synthetic, so the prior 202-only assertion didn't actually prove the
// values reached the spawn path). Fail-soft: missing / non-string /
// allow-list-miss / empty-string all return `undefined` for that field
// → spawn falls back to env default.
// VIB-169 — parse the POST /pending body into a normalised
// `EnqueueInput`. The pure parser keeps mailbox-domain validation in
// the mailbox module (single point of enforcement) — its job is the
// JSON-shape layer only: pull strings out of the body, default
// `source` to `'user'` so the legacy `{ text }` composer keeps
// working, and pass everything else through verbatim. Notably, the
// parser does NOT downgrade unknown `source` values: it preserves the
// raw string (force-cast via `unknown`) so `mailbox.enqueue` can
// reject it with `invalid_source` per spec ("all rejections explicit
// — no silent drops"). VIB-169 round-1 review finding #1.
export function parseEnqueueInput(
  body: Record<string, unknown> | undefined,
): EnqueueInput {
  const text = typeof body?.text === 'string' ? body.text : '';
  const rawSource = body?.source;
  // Preserve any string source verbatim; default missing/non-string
  // to `'user'`. The mailbox layer validates against the allow-list.
  let source: SenderKind;
  if (rawSource === undefined || rawSource === null) {
    source = 'user';
  } else if (typeof rawSource === 'string') {
    // Force-cast so the unknown string survives into `enqueue`'s
    // VALID_SOURCES check. This is the intentional escape hatch that
    // makes `invalid_source` rejections reachable from HTTP.
    source = rawSource as SenderKind;
  } else {
    // Non-string source (number / object / boolean) — clearly malformed;
    // treat as an invalid source (will be rejected by the mailbox layer
    // with `invalid_source` after the VALID_SOURCES lookup misses).
    source = String(rawSource) as SenderKind;
  }
  const fromSessionId =
    typeof body?.fromSessionId === 'string' && body.fromSessionId
      ? body.fromSessionId
      : undefined;
  const invocationId =
    typeof body?.invocationId === 'string' && body.invocationId
      ? body.invocationId
      : undefined;
  const schedulerRuleId =
    typeof body?.schedulerRuleId === 'string' && body.schedulerRuleId
      ? body.schedulerRuleId
      : undefined;
  const rawPriority = body?.priority;
  const priority: 'normal' | 'high' | undefined =
    rawPriority === 'high' || rawPriority === 'normal'
      ? rawPriority
      : undefined;
  return {
    text,
    source,
    ...(fromSessionId ? { fromSessionId } : {}),
    ...(invocationId ? { invocationId } : {}),
    ...(schedulerRuleId ? { schedulerRuleId } : {}),
    ...(priority ? { priority } : {}),
  };
}

// VIB-169 — Map an EnqueueAck rejection reason to an HTTP status. Picked
// to match the legacy VIB-151 surface where possible (text_required was
// previously 400; the rest are new). Quota / cap rejections are 429 so
// peers can interpret them as load-shedding rather than auth failures.
// Correlation-field rejections (`agent_requires_from_session_id`,
// `scheduler_requires_rule_id`) are 400 — the sender submitted a
// structurally incomplete envelope, which is a client mistake, not a
// load condition.
export function rejectStatusFor(
  reason:
    | 'mailbox_full'
    | 'sender_quota_exceeded'
    | 'text_required'
    | 'invalid_source'
    | 'agent_requires_from_session_id'
    | 'scheduler_requires_rule_id',
): 400 | 429 {
  switch (reason) {
    case 'text_required':
    case 'invalid_source':
    case 'agent_requires_from_session_id':
    case 'scheduler_requires_rule_id':
      return 400;
    case 'mailbox_full':
    case 'sender_quota_exceeded':
      return 429;
  }
}

export function parseTurnOverrides(
  body: Record<string, unknown> | undefined,
): TurnOverrides {
  const rawModel = body?.model;
  const rawEffort = body?.effort;
  return {
    model:
      typeof rawModel === 'string' && ALLOWED_MODELS.has(rawModel)
        ? rawModel
        : undefined,
    effort:
      typeof rawEffort === 'string' && ALLOWED_EFFORTS.has(rawEffort)
        ? rawEffort
        : undefined,
  };
}

// VIB-151 / VIB-169 — server-side turn loop: runs the initial turn,
// then drains `s.mailbox` at each successful boundary and re-enters
// with the concatenated source-tagged prompt per spike-a2a-coordination-
// design.md §4.6.
//
// The loop terminates when any of:
//   • the previous turn outcome was `failed` or `cancelled` (preserve
//     mailbox so the user decides — manual retry, or DELETE pending)
//   • the mailbox is empty after a successful turn
//
// Drain ordering (VIB-169): weighted round-robin across per-source FIFO
// buckets — `user:2, agent:1, scheduler:1, system:1` per cycle. All
// drained entries are joined with a blank line so the LLM sees them as
// a single composite turn (each marked with its source-tagged prefix
// via `promptPrefix`).
async function runTurnLoop(
  s: Session,
  initialText: string,
  initialRunId: string,
  overrides: { model?: string; effort?: string } = {},
): Promise<void> {
  let text = initialText;
  let runId = initialRunId;
  while (true) {
    await runTurn(s, text, runId, overrides);
    // Drain ONLY at successful boundaries. `failed` / `cancelled` outcomes
    // preserve the queue so the user can decide (manual retry, or DELETE
    // pending entries before issuing a fresh `POST /messages`).
    if (s.lastTurnOutcome !== 'success') break;
    if (s.mailbox.length === 0) break;
    // Weighted round-robin drain across per-source FIFO buckets. Empties
    // the mailbox in place (drain pulls every entry; the per-cycle
    // weights only determine the resulting order).
    const drained = mailboxDrain(s.mailbox);
    s.mailbox.length = 0;
    const drainedIds = drained.map((m) => m.id);
    text = drained.map(promptPrefix).join('\n\n');
    runId = `turn-${randomUUID()}`;
    // Emit MidTurnDelivered BEFORE flipping status to 'running'. The UI
    // reducer interprets this as "drained — dismiss banner"; the following
    // `RunStarted` then opens the new turn. Order on the wire is:
    //   RunFinished{success} (prior turn) → MidTurnDelivered → RunStarted
    // which matches the C3 §3 mermaid sequence (boundary first, new turn
    // second). VIB-169 adds the `mailbox_drained` Custom event right
    // after `MidTurnDelivered` so future consumers (peer-agent ack
    // callbacks in VIB-170; mailbox UI in VIB-172) get the source-
    // tagged envelope without parsing the prompt prefix back out.
    await emitMidTurnEvent(s, {
      type: 'MidTurnDelivered',
      pendingIds: drainedIds,
      text,
      runId,
    });
    await emitMidTurnEvent(s, {
      type: 'Custom',
      name: 'mailbox_drained',
      value: {
        runId,
        drained: drained.map(serializeDrainedEntry),
      },
    });
    await s.log.append({
      kind: 'mid_turn_drained',
      runId,
      drainedIds,
      // VIB-169 — include per-source counts so JSONL forensic queries
      // can answer "did this turn drain a peer message?" without
      // re-parsing the prompt text. Pure observation; no behavior shift.
      sources: countBySource(drained),
    });
    s.status = 'running';
    s.currentRunId = runId;
    // VIB-151 R1 — release the drain lock once status is back to
    // 'running'; the next turn now owns the running state and POST
    // /messages will be rejected on the `status !== 'ready'` branch
    // (same as the original-turn case).
    s.drainInProgress = false;
    touch(s);
    await s.log.append({
      kind: 'turn_started',
      runId,
      text,
      source: 'mid_turn_drain',
      drainedPendingIds: drainedIds,
    });
  }
}

// VIB-169 — `mailbox_drained` Custom event payload entry. Mirrors the
// `InboundMessage` shape but omits sender-private fields that have no
// consumer in v1 (the envelope carries everything the future peer-ack
// + UI work needs). Kept as a thin projection so a future refactor can
// reshape it without touching the drain path.
function serializeDrainedEntry(m: InboundMessage): Record<string, unknown> {
  return {
    id: m.id,
    source: m.source,
    text: m.text,
    ts: m.ts,
    ...(m.fromSessionId ? { fromSessionId: m.fromSessionId } : {}),
    ...(m.invocationId ? { invocationId: m.invocationId } : {}),
    ...(m.schedulerRuleId ? { schedulerRuleId: m.schedulerRuleId } : {}),
    ...(m.priority ? { priority: m.priority } : {}),
  };
}

function countBySource(
  drained: InboundMessage[],
): Record<SenderKind, number> {
  const counts: Record<SenderKind, number> = {
    user: 0,
    agent: 0,
    scheduler: 0,
    system: 0,
  };
  for (const m of drained) counts[m.source] += 1;
  return counts;
}

// VIB-151 — direct AG-UI emission outside of a per-turn `Emitter`. Used
// for mid-turn lifecycle events that fire either while a turn is in
// flight (Pending / Canceled) or between turns (Delivered, ahead of the
// next RunStarted). Mirrors the per-turn sink's "write to log + channel"
// shape; the log append is awaited (forensic ordering matters) while the
// channel send is fire-and-forget (consistent with the per-turn sink).
async function emitMidTurnEvent(
  s: Session,
  ev: AgUiEvent,
): Promise<void> {
  await s.log.append({ kind: 'agui_event', event: ev });
  void s.channel?.send(ev);
}

async function runTurn(
  s: Session,
  text: string,
  runId: string,
  overrides: { model?: string; effort?: string } = {},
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
  // VIB-149 — resolve the gauge denominator from the model the turn
  // will spawn against. Falls back to the env default and finally the
  // table default in `context-usage.ts`.
  const modelForTurn = overrides.model ?? env.claudeModel ?? undefined;
  const modelContextWindow = contextWindowFor(modelForTurn);
  const emitter = new Emitter({
    threadId: s.id,
    runId,
    sink,
    modelContextWindow,
  });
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
  // VIB-128 — capture the resume mode BEFORE spawning so the spawn-line
  // log records what we attempted, even if the spawn throws.
  const resume = s.claudeInitialized;
  try {
    try {
      proc = spawnClaude({
        cwd: s.cwd,
        prompt: text,
        sessionId: s.id,
        resume,
        // VIB-197 — per-session executor wins over env.executor in the
        // spawn dispatch.
        executor: s.executor,
        // VIB-136 — per-turn `--model` / `--effort` overrides forwarded
        // from the request body. Already validated against the
        // allow-list at the route entry; passing `undefined` for
        // either preserves the prior env-default behavior.
        model: overrides.model,
        effort: overrides.effort,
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
    // VIB-128 — record the actual argv used (informational; covers the
    // AC "spawn argv logged to JSONL"). Flip `claudeInitialized` to
    // `true` immediately so the NEXT turn's spawn uses `--resume`,
    // even if THIS spawn subsequently exits non-zero (claude has
    // already persisted the session under the UUID by the time the
    // process is up).
    await s.log.append({
      kind: 'spawn',
      runId,
      argv: proc.argv,
      resume,
    });
    s.claudeInitialized = true;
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
      // VIB-151 — outcome is `cancelled`; the loop wrapper preserves the
      // pending queue (user-initiated abort, user decides what to do).
      s.lastTurnOutcome = 'cancelled';
    } else if (resultIsError) {
      s.status = 'failed';
      s.lastTurnOutcome = 'failed';
    } else {
      s.status = 'ready';
      s.lastTurnOutcome = 'success';
    }
    s.currentRunId = undefined;
    s.emitter = undefined;
    // VIB-151 R1 — synchronously claim the drain window so a concurrent
    // `POST /messages` arriving during the finally's awaits below (or
    // during the wrapper's `MidTurnDelivered` / `mid_turn_drained`
    // awaits) sees `drainInProgress === true` and is rejected with a
    // 409. Only set when a drain WILL happen (success outcome + non-
    // empty queue); the wrapper clears it after its status flip, or
    // we clear it here if the conditions aren't met so the flag never
    // lingers true beyond the drain window itself.
    if (
      s.lastTurnOutcome === 'success' &&
      s.mailbox.length > 0
    ) {
      s.drainInProgress = true;
    } else {
      s.drainInProgress = false;
    }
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

// ─── VIB-129: history replay support ───────────────────────────────────

// Reads the session JSONL once and returns every `agui_event` payload in
// chronological order. Tolerates partial last lines (a session that's
// actively writing may have a JSON fragment at EOF — same pattern as
// `summarizeSessionFile`). Returns `[]` for missing or unreadable files
// so the route's onReady can fall through to the fresh-session path.
//
// Performance: this allocates the full file contents in memory once. For
// the AC's 100-event budget the cost is < 100KB and a few ms. If a
// session ever grows past tens of thousands of events, this becomes a
// follow-up to stream-parse rather than slurp.
async function readHistoricalAguiEvents(
  logPath: string,
): Promise<AgUiEvent[]> {
  let text: string;
  try {
    text = await Bun.file(logPath).text();
  } catch {
    return [];
  }
  const events: AgUiEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    let parsed: { kind?: string; event?: unknown };
    try {
      parsed = JSON.parse(line) as typeof parsed;
    } catch {
      continue;
    }
    if (parsed.kind !== 'agui_event') continue;
    if (!parsed.event || typeof parsed.event !== 'object') continue;
    events.push(parsed.event as AgUiEvent);
  }
  return events;
}

// ─── VIB-119: GET /api/sessions support ────────────────────────────────

interface SessionSummary {
  id: string;
  cwd: string;
  // VIB-197 — executor pinned at session-creation time. Reads from the
  // `session_started.executor` JSONL field; defaults to `'claude'` for
  // pre-VIB-197 sessions (those JSONL lines had no executor field).
  // Optional because VK-imported rows (read-only, foreign install) don't
  // expose this; the picker UI hides the badge for those rows.
  executor?: ExecutorName;
  started_at: number;
  last_active_at: number;
  turn_count: number;
  // `released` is added on top of the in-memory `SessionStatus` set
  // because once a session's slot is freed (DELETE / idle sweep) the JSONL
  // ends with `session_released` but the in-memory enum no longer applies.
  status: 'ready' | 'running' | 'failed' | 'released';
  // VIB-137 — provenance flag for the picker UI. `native` rows come from
  // `env.sessionDir` and are full read/write sessions; `vk` rows come from
  // `env.vkSessionDir` (a Vibe Kanban install) and are read-only.
  source: 'native' | 'vk';
  // VIB-149 — user-assigned thread name. `undefined` when never renamed;
  // the picker UI falls back to the cwd. Append-only — the latest
  // `session_renamed` entry in the JSONL log wins.
  name?: string;
}

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

function clampLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_LIST_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIST_LIMIT;
  return Math.min(n, MAX_LIST_LIMIT);
}

function clampOffset(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

// VIB-149 — Lightweight tail-scan for the latest `session_renamed.name`.
// Used by GET /api/sessions/:id to surface the current name for a live
// session without triggering the full `summarizeSessionFile` pass. Returns
// `undefined` when no rename entry exists.
async function readLatestSessionName(
  path: string,
): Promise<string | undefined> {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch {
    return undefined;
  }
  let latest: string | undefined;
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as { kind?: string; name?: unknown };
      if (parsed.kind === 'session_renamed' && typeof parsed.name === 'string') {
        latest = parsed.name;
      }
    } catch {
      /* tolerate partial trailing line */
    }
  }
  return latest;
}

// Single-pass JSONL scan. Returns `undefined` for files that don't look
// like session logs (no `session_started` line, unreadable, etc.) so the
// caller can simply filter out non-summaries — keeps the route handler
// loop linear.
async function summarizeSessionFile(
  path: string,
  id: string,
): Promise<SessionSummary | undefined> {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch {
    return undefined;
  }
  let cwd: string | undefined;
  let executor: ExecutorName = 'claude';
  let started_at = 0;
  let last_active_at = 0;
  let turn_count = 0;
  let released = false;
  let name: string | undefined;
  // `lastTurnStatus` reflects the most recent `turn_ended.status` so a
  // session that ran a successful turn after a failed one shows `ready`,
  // not `failed`. Same for the reverse — a later failed turn supersedes
  // an earlier successful one.
  let lastTurnStatus: 'ready' | 'failed' | undefined;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let parsed: { t?: number; kind?: string; [k: string]: unknown };
    try {
      parsed = JSON.parse(line) as typeof parsed;
    } catch {
      // Tolerate a partially-flushed last line — a session that's
      // actively writing may have a JSON fragment at EOF. We don't want
      // to drop the whole summary just because of a transient tail.
      continue;
    }
    const t = typeof parsed.t === 'number' ? parsed.t : 0;
    if (t > last_active_at) last_active_at = t;
    if (parsed.kind === 'session_started') {
      if (typeof parsed.cwd === 'string') cwd = parsed.cwd;
      // VIB-197 — read the pinned executor. Legacy sessions written
      // before VIB-197 omit this field; the `'claude'` default
      // initialised above covers them.
      if (isSupportedExecutor(parsed.executor)) {
        executor = parsed.executor;
      }
      if (started_at === 0) started_at = t;
    } else if (parsed.kind === 'turn_summary') {
      turn_count += 1;
    } else if (parsed.kind === 'turn_ended') {
      const st = parsed.status;
      if (st === 'ready' || st === 'failed') lastTurnStatus = st;
    } else if (parsed.kind === 'session_released') {
      released = true;
    } else if (parsed.kind === 'session_renamed') {
      // VIB-149 — latest rename wins. Last-write-wins is the natural
      // semantic for append-only naming.
      if (typeof parsed.name === 'string') name = parsed.name;
    }
  }
  if (cwd === undefined) return undefined;
  if (last_active_at === 0) last_active_at = started_at;
  let status: SessionSummary['status'] = 'ready';
  if (released) status = 'released';
  else if (lastTurnStatus === 'failed') status = 'failed';
  return {
    id,
    cwd,
    executor,
    started_at,
    last_active_at,
    turn_count,
    status,
    source: 'native',
    ...(name ? { name } : {}),
  };
}
