// Hono streamSSE bridge with idle heartbeat.
//
// `openSseChannel(c, opts)` returns a Hono `Response` whose body is an
// open SSE stream. While the stream is alive, `opts.onReady` receives a
// `SseChannel` handle that the rest of the server (the per-turn emitter
// in particular) can use to push AG-UI events. A background timer writes
// `: ping\n\n` every `HEARTBEAT_MS` so idle proxies and EventSource clients
// don't time out the connection.
//
// The streamSSE callback intentionally blocks on a Promise that only
// resolves when the channel is closed — that's how Hono's `streamSSE`
// signals "keep the stream open until I tell you otherwise".

import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { AgUiEvent } from '../shared/agui-types.ts';

export const HEARTBEAT_MS = 15_000;

export interface SseChannel {
  send(ev: AgUiEvent): Promise<void>;
  // Push a raw `: <text>\n\n` SSE comment line. Used for heartbeats; can
  // also be used by callers for diagnostic notes.
  sendComment(comment: string): Promise<void>;
  // Close the underlying stream from the server side. Idempotent.
  close(): Promise<void>;
  readonly closed: boolean;
}

export interface OpenSseOpts {
  onReady?: (ch: SseChannel) => void | Promise<void>;
  onClose?: () => void | Promise<void>;
  heartbeatMs?: number;
}

export function openSseChannel(c: Context, opts: OpenSseOpts = {}): Response {
  const heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;

  return streamSSE(c, async (stream) => {
    let closed = false;
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const markClosed = () => {
      if (closed) return;
      closed = true;
      resolveDone();
    };

    const channel: SseChannel = {
      get closed() {
        return closed || stream.aborted || stream.closed;
      },
      async send(ev) {
        if (this.closed) return;
        try {
          await stream.writeSSE({
            event: ev.type,
            data: JSON.stringify(ev),
          });
        } catch {
          markClosed();
        }
      },
      async sendComment(comment) {
        if (this.closed) return;
        try {
          // SSE comments start with `:` and have no `data:` prefix. Bypass
          // `writeSSE` which always prefixes `data:` — using it would turn
          // a heartbeat into a real payload visible to clients.
          await stream.write(`: ${comment}\n\n`);
        } catch {
          markClosed();
        }
      },
      async close() {
        if (closed) return;
        markClosed();
        try {
          await stream.close();
        } catch {
          /* already closed */
        }
      },
    };

    stream.onAbort(() => {
      markClosed();
    });

    const heartbeat = setInterval(() => {
      void channel.sendComment('ping');
    }, heartbeatMs);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    try {
      await opts.onReady?.(channel);
      await done;
    } finally {
      clearInterval(heartbeat);
      void opts.onClose?.();
    }
  });
}
