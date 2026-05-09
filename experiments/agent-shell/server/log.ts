import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from './env.ts';

export type LogEntry = { t: number; kind: string; [k: string]: unknown };
export type LogEntryInput = { kind: string; [k: string]: unknown };

export interface SessionLog {
  path: string;
  append(entry: LogEntryInput): Promise<void>;
  close(): Promise<void>;
}

export async function openLog(sessionId: string): Promise<SessionLog> {
  await mkdir(env.sessionDir, { recursive: true });
  const path = join(env.sessionDir, `${sessionId}.jsonl`);
  const file = Bun.file(path);
  const writer = file.writer();
  let closed = false;

  return {
    path,
    async append(entry) {
      if (closed) return;
      const full: LogEntry = { t: Date.now(), ...entry };
      writer.write(`${JSON.stringify(full)}\n`);
      await writer.flush();
    },
    async close() {
      if (closed) return;
      closed = true;
      await writer.end();
    },
  };
}
