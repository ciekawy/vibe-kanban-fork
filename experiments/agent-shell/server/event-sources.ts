// VIB-193 — Universal `EventSource` abstraction.
//
// An `EventSource` is anything that yields UTF-8 JSONL chunks in
// partial-mode stream-json shape (the same shape `parser.ts` + `agui.ts`
// consume for Claude's `stream_event` line family). Adapters compose one
// or more sources to feed the route layer's `LineBuffer` + `Emitter`
// pipeline.
//
// Two strategies ship in this PR:
//
//   - `stdoutStreamSource`  → a passthrough wrapper around an upstream
//                             `ReadableStream<Uint8Array>` (Claude's
//                             `--output-format=stream-json` stdout, the
//                             VIB-192 HTTPS body, etc.). Pure extraction
//                             — no behaviour change vs the existing
//                             pattern.
//
//   - `transcriptTailSource` → tails a JSONL file the CLI writes for its
//                              own internal logging (agy's
//                              `~/.gemini/antigravity-cli/brain/<uuid>/`
//                              transcript today; Cline's task `.json`
//                              files tomorrow). Calls an executor-
//                              specific `parseLine` callback to translate
//                              each transcript line into 0+ stream-json
//                              events.
//
// The seam is intentionally narrow: strategies are functions returning
// `EventSource`, NOT classes. No registry, no plugin framework. Sized so
// that adding a future Cline / Cursor adapter is a ~50-line `parseLine`
// callback + ~5-line wiring (sketch in `.holicode/specs/agent-shell/
// spike-eventsource-abstraction.md` §3.3).
//
// VIB-191 patterns carry over:
//   - `MAX_DELTA_CHARS = 1 MiB` per text/thinking delta (parser.ts cap
//     hygiene; round-1 review finding #2).
//   - `isCancelled()` suppression of terminal lines on adapter-initiated
//     cancel (round-1 review finding #1).

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

// Maximum characters of executor text per synthesised `text_delta` /
// `thinking_delta` event. Kept well below `parser.ts:MAX_LINE_BYTES`
// (16 MiB) so the JSON-escaped envelope around a chunk (worst-case ~6×
// for `\uXXXX`-heavy payloads) still fits on one line. Moved here from
// `spawn-agy.ts` so every strategy can reuse the same constant.
export const MAX_DELTA_CHARS = 1 * 1024 * 1024;

// Default discovery timeout for `transcriptTailSource`. Sized off the
// observed CLI startup window (~2.2 s for agy; comfortable headroom so a
// slow boot does NOT flake into the graceful-degradation branch).
//
// NOTE(vib-193-followup-2): polling-based discovery is simple but burns
// FS syscalls. When the workspace runs many concurrent adapters, swap to
// `fs.watch` (inotify on Linux; FSEvents on macOS; ReadDirectoryChangesW
// on Windows) — most of the cost moves into the kernel. The cross-platform
// behaviour gap is real (Bun's `fs.watch` is recursive-default differently
// per OS) so polling stays correct-everywhere as the PoC default.
export const DEFAULT_DISCOVERY_TIMEOUT_MS = 8000;
export const DEFAULT_POLL_INTERVAL_MS = 150;

export interface EventSource {
  /**
   * Lazy async iterator of UTF-8 JSONL chunks. Each yielded `Uint8Array`
   * is one or more newline-terminated lines; chunks never split a line.
   * The route layer feeds these into `LineBuffer` for newline-safe
   * decoding, then into the executor-agnostic `parser.parseLine`.
   */
  stream: AsyncIterable<Uint8Array>;

  /**
   * Stop producing events. Idempotent; may be called from a different
   * task than the iterator's consumer. Implementations must release any
   * FS watchers / readers and close the iterator cleanly so a `for await`
   * loop returns rather than hanging.
   */
  close(): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────
// JSONL line builders — keep stream-json synthesis uniform across
// strategies. Mirror the shape `agui.ts:handleStreamEvent` parses.

const enc = new TextEncoder();

export function jsonl(obj: unknown): Uint8Array {
  return enc.encode(JSON.stringify(obj) + '\n');
}

export function messageStartLine(messageId: string): Uint8Array {
  return jsonl({
    type: 'stream_event',
    event: { type: 'message_start', message: { id: messageId } },
  });
}

export function textBlockStartLine(index = 0): Uint8Array {
  return jsonl({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index,
      content_block: { type: 'text' },
    },
  });
}

export function textDeltaLine(text: string, index = 0): Uint8Array {
  return jsonl({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index,
      delta: { type: 'text_delta', text },
    },
  });
}

export function thinkingDeltaLine(thinking: string, index = 0): Uint8Array {
  return jsonl({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index,
      delta: { type: 'thinking_delta', thinking },
    },
  });
}

export function blockStopLine(index = 0): Uint8Array {
  return jsonl({
    type: 'stream_event',
    event: { type: 'content_block_stop', index },
  });
}

export function messageStopLine(): Uint8Array {
  return jsonl({ type: 'stream_event', event: { type: 'message_stop' } });
}

export function resultSuccessLine(): Uint8Array {
  return jsonl({ type: 'result', subtype: 'success' });
}

export function resultErrorLine(tail: string): Uint8Array {
  return jsonl({
    type: 'result',
    subtype: 'error',
    result: tail.slice(0, 2048),
    is_error: true,
  });
}

/** Slice `text` into chunks ≤ MAX_DELTA_CHARS characters. */
export function* chunkText(text: string): Iterable<string> {
  if (text.length === 0) {
    yield '';
    return;
  }
  for (let i = 0; i < text.length; i += MAX_DELTA_CHARS) {
    yield text.slice(i, i + MAX_DELTA_CHARS);
  }
}

// ─────────────────────────────────────────────────────────────────────
// stdoutStreamSource — passthrough wrapper around a ReadableStream.

export interface StdoutStreamOpts {
  stdout: ReadableStream<Uint8Array>;
}

export function stdoutStreamSource(opts: StdoutStreamOpts): EventSource {
  let closed = false;

  async function* iterate(): AsyncIterable<Uint8Array> {
    const reader = opts.stdout.getReader();
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        yield value;
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already released */
      }
    }
  }

  return {
    stream: iterate(),
    async close() {
      if (closed) return;
      closed = true;
      try {
        await opts.stdout.cancel();
      } catch {
        /* already cancelled / locked */
      }
    },
  };
}

// ─────────────────────────────────────────────────────────────────────
// transcriptTailSource — discover a CLI-managed dir, then tail a JSONL.

/** State threaded through `parseLine` calls so a parser can track
 *  per-turn things like "have I opened the host message yet?". */
export interface ParseState {
  messageId: string;
  messageStarted: boolean;
  textBlockOpened: boolean;
  emittedAny: boolean;
}

export interface TranscriptTailOpts {
  /** Root directory to watch for the new conversation dir. */
  brainRoot: string;
  /** Spawn moment in `Date.now()` ms — anchors discovery's time window. */
  startedAt: number;
  /** Relative path inside the discovered dir where the JSONL lives. */
  transcriptRelPath: string;
  /** Decode one transcript line into 0+ stream-json events. */
  parseLine: (line: string, state: ParseState) => Iterable<Uint8Array>;
  /** Resolves when the executor process exits — terminates the tail loop. */
  exited: Promise<unknown>;
  /** isCancelled hook — when true, the tail closes silently with no
   *  terminal lines. Same shape as VIB-191's `synthesiseAguiStream`. */
  isCancelled?: () => boolean;
  /** Stable host message id (`agy-<uuid>` / `cline-<uuid>` / etc.).
   *  Passed into `ParseState.messageId`. */
  messageId: string;
  /** Discovery timeout in ms. After this, the source closes with no
   *  emitted lines so the caller can fall back. */
  discoveryTimeoutMs?: number;
  /** Polling interval (ms) for both dir-discovery and file-tail. */
  pollIntervalMs?: number;
  /** Override the dir-locator (test-only DI). */
  locateDir?: (
    root: string,
    startedAt: number,
    preSnapshot: Set<string>,
    deadline: number,
    pollIntervalMs: number,
    isCancelled?: () => boolean,
  ) => Promise<string | null>;
  /** Hook fired exactly once the dir is discovered — useful for diagnostic
   *  logging from the host adapter. */
  onDirDiscovered?: (dir: string) => void;
}

/** Default discovery: pre-snapshot the root at construction time, then
 *  poll for new dirs whose `ctime` is at or after `startedAt`. Tie-break
 *  by closest-ctime, then lexicographic name so two adapters racing on
 *  the same exact ctime never both bind to the same dir.
 *
 *  NOTE(vib-193-followup-3): the closest-ctime + lex-name tie-break is a
 *  heuristic. A future iteration should use a lock-file (`.holicode/agy-
 *  invocations/<startedAt>.lock` claimed via atomic create) or an
 *  invocation-id passed to the CLI so adapters never have to guess which
 *  dir is theirs.
 */
async function locateDirByPolling(
  root: string,
  startedAt: number,
  preSnapshot: Set<string>,
  deadline: number,
  pollIntervalMs: number,
  isCancelled?: () => boolean,
): Promise<string | null> {
  while (Date.now() < deadline) {
    if (isCancelled?.()) return null;
    let dirs: string[];
    try {
      dirs = await readdir(root);
    } catch {
      // Root missing (e.g. agy never ran on this host) — treat as
      // discovery-failure and let the caller fall back.
      return null;
    }
    const candidates = dirs.filter((d) => !preSnapshot.has(d));
    if (candidates.length > 0) {
      const stamped = await Promise.all(
        candidates.map(async (name) => {
          try {
            const s = await stat(join(root, name));
            return { name, path: join(root, name), ctimeMs: s.ctimeMs };
          } catch {
            return null;
          }
        }),
      );
      const viable = stamped.filter((c): c is { name: string; path: string; ctimeMs: number } => c !== null);
      if (viable.length > 0) {
        viable.sort(
          (a, b) =>
            Math.abs(a.ctimeMs - startedAt) - Math.abs(b.ctimeMs - startedAt) ||
            a.name.localeCompare(b.name),
        );
        return viable[0]!.path;
      }
    }
    await sleep(pollIntervalMs);
  }
  return null;
}

/** Sleep without burning a stack frame in the hot path. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function transcriptTailSource(opts: TranscriptTailOpts): EventSource {
  const discoveryTimeoutMs = opts.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const locate = opts.locateDir ?? locateDirByPolling;

  let closed = false;
  let dirFound: string | null = null;

  async function snapshot(): Promise<Set<string>> {
    try {
      return new Set(await readdir(opts.brainRoot));
    } catch {
      // No root yet — empty pre-snapshot; the dir creation IS our signal.
      return new Set<string>();
    }
  }

  async function* iterate(): AsyncIterable<Uint8Array> {
    const preSnapshot = await snapshot();
    const deadline = opts.startedAt + discoveryTimeoutMs;
    const dir = await locate(
      opts.brainRoot,
      opts.startedAt,
      preSnapshot,
      deadline,
      pollIntervalMs,
      opts.isCancelled,
    );
    if (closed || opts.isCancelled?.()) return;
    if (dir === null) {
      // Graceful degradation: yield nothing. The caller (host adapter)
      // observes an empty source and falls back to its plain-text synth
      // path. Crucially, this is NOT an error — `agy` may have exited
      // before writing anything (e.g. auth lapsed; see spike doc §2.3),
      // or the JSONL shape changed in a future version
      // (NOTE(vib-193-followup-6) — sniff-and-fall-back).
      return;
    }
    dirFound = dir;
    opts.onDirDiscovered?.(dir);

    const transcriptPath = join(dir, opts.transcriptRelPath);
    const state: ParseState = {
      messageId: opts.messageId,
      messageStarted: false,
      textBlockOpened: false,
      emittedAny: false,
    };

    yield* tailJsonl({
      path: transcriptPath,
      exited: opts.exited,
      isCancelled: opts.isCancelled,
      pollIntervalMs,
      parseLine: opts.parseLine,
      state,
      closed: () => closed,
    });

    if (opts.isCancelled?.()) return;
    // Terminal close — the host adapter decides whether to emit
    // `result/success` (handled by the host, since it knows the exit
    // code). We just close out any open blocks that the file ended on.
    if (state.textBlockOpened) {
      yield blockStopLine(0);
      state.textBlockOpened = false;
    }
    if (state.messageStarted) {
      yield messageStopLine();
      state.messageStarted = false;
    }
  }

  return {
    stream: iterate(),
    async close() {
      closed = true;
      // No FS handles held outside the loop iterations themselves — the
      // tail uses `Bun.file().slice().arrayBuffer()` and closes per read.
      void dirFound; // keep reference for future diagnostic surfacing
    },
  };
}

/** Tail a JSONL file from byte offset 0, then incrementally from the
 *  last-known size on each poll. Stops when `exited` resolves AND the
 *  final read drained any tail bytes. */
async function* tailJsonl(opts: {
  path: string;
  exited: Promise<unknown>;
  isCancelled?: () => boolean;
  pollIntervalMs: number;
  parseLine: (line: string, state: ParseState) => Iterable<Uint8Array>;
  state: ParseState;
  closed: () => boolean;
}): AsyncIterable<Uint8Array> {
  let offset = 0;
  let pending = '';
  let exitedFlag = false;
  void opts.exited.then(() => {
    exitedFlag = true;
  });

  // Wait for the file to appear (it's created lazily on first line
  // append). Use the same exit/cancel/poll cadence so a fast-failing
  // process doesn't hang us.
  // NOTE(vib-193-followup-2): inotify here too — would zero-cost wait
  // for the file's first write.
  while (!opts.closed() && !opts.isCancelled?.()) {
    const f = Bun.file(opts.path);
    const exists = await f.exists();
    if (exists) break;
    if (exitedFlag) {
      // Process is gone and no transcript was written — nothing to tail.
      return;
    }
    await sleep(opts.pollIntervalMs);
  }

  while (!opts.closed() && !opts.isCancelled?.()) {
    const f = Bun.file(opts.path);
    let size: number;
    try {
      size = f.size;
    } catch {
      // File vanished — treat as end-of-tail.
      break;
    }
    if (size > offset) {
      // Bun.file().slice(start, end) returns a new BunFile slice.
      const slice = f.slice(offset, size);
      const text = await slice.text();
      offset = size;
      pending += text;
      // Split on `\n`, hold the trailing partial line for the next read.
      let nl = pending.indexOf('\n');
      while (nl >= 0) {
        const line = pending.slice(0, nl);
        pending = pending.slice(nl + 1);
        if (line.length > 0) {
          for (const ev of opts.parseLine(line, opts.state)) {
            if (opts.isCancelled?.()) return;
            yield ev;
          }
        }
        nl = pending.indexOf('\n');
      }
    }
    if (exitedFlag && size === offset) {
      // Process exited and the file's tail is fully drained — flush any
      // trailing non-newline-terminated partial line, then exit.
      if (pending.length > 0) {
        for (const ev of opts.parseLine(pending, opts.state)) {
          if (opts.isCancelled?.()) return;
          yield ev;
        }
      }
      return;
    }
    await sleep(opts.pollIntervalMs);
  }
}

// ─────────────────────────────────────────────────────────────────────
// mergeSources — interleave multiple sources by emission order.

/** Merge multiple `EventSource`s into one. Events from each input are
 *  forwarded in the order they arrive (race semantics, NOT round-robin).
 *  Useful for an adapter that wants to splice transcript-derived
 *  thinking with a stdout-derived visible-content stream. Today no
 *  adapter uses this — `transcriptTailSource` alone provides both
 *  halves for `agy`. The seam is here so a future executor that emits
 *  thinking via one channel and visible via another can compose
 *  without bespoke glue.
 *
 *  NOTE(vib-193-followup-7): the merge is naive race-as-arrives. A
 *  future iteration may need timestamp-tagged events with a small
 *  reorder buffer so a slow source can't dump a thinking burst after
 *  the visible text already closed. Not load-bearing today.
 */
export function mergeSources(sources: EventSource[]): EventSource {
  let closed = false;

  async function* iterate(): AsyncIterable<Uint8Array> {
    // Each pending entry holds the next chunk for one source. We race
    // them with `Promise.race`, yield the winner, then re-prime that
    // source's read. Done when all sources have signalled `done`.
    type Slot = {
      idx: number;
      iter: AsyncIterator<Uint8Array>;
      next: Promise<IteratorResult<Uint8Array> & { idx: number }>;
    };
    const slots: Slot[] = sources.map((s, idx) => {
      const iter = s.stream[Symbol.asyncIterator]();
      const next = iter.next().then((r) => ({ ...r, idx }));
      return { idx, iter, next };
    });

    const active = new Map(slots.map((s) => [s.idx, s]));

    while (!closed && active.size > 0) {
      const winners = Array.from(active.values()).map((s) => s.next);
      const result = await Promise.race(winners);
      const slot = active.get(result.idx);
      if (!slot) continue;
      if (result.done) {
        active.delete(result.idx);
        continue;
      }
      yield result.value;
      slot.next = slot.iter.next().then((r) => ({ ...r, idx: slot.idx }));
    }
  }

  return {
    stream: iterate(),
    async close() {
      closed = true;
      await Promise.all(sources.map((s) => s.close().catch(() => undefined)));
    },
  };
}
