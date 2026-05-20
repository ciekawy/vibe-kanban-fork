// VIB-191 — runtime model discovery per executor.
//
// Design principle (from VIB-191 addendum): UI model pickers MUST NOT
// hardcode a build-pinned list. Each executor adapter probes the installed
// CLI for its model surface at runtime; we fall back to a small hardcoded
// list ONLY when the probe fails (network down, binary missing, unexpected
// output format).
//
// This module is the single seam for that pattern. Today only the `agy`
// adapter probes via the `.holicode/scripts/agy-exec.sh --list-models`
// wrapper (which itself attempts in-CLI probes first and falls back to
// `["gemini-3.5-flash"]` because agy 1.0.0 has no headless model surface).
// The Claude executor still uses the legacy `routes.ts` `ALLOWED_MODELS`
// constant; a follow-up should refactor it to use this seam too.

import { resolve } from 'node:path';
import { env } from './env.ts';

export interface ModelInfo {
  id: string;
  // Free-form provenance — useful for the UI to surface "auto-discovered
  // from `agy`" vs "static fallback" without inspecting the array length.
  source: 'probe' | 'fallback';
}

function defaultAgyWrapperPath(): string {
  return resolve(import.meta.dir, '..', '..', '..', '.holicode/scripts/agy-exec.sh');
}

// Run the agy wrapper's --list-models mode and parse newline-delimited
// model ids. Failures (binary missing, non-zero exit, empty output, parse
// error) fall through to `AGY_FALLBACK_MODELS`. The wrapper itself already
// implements the same fallback semantically — this layer adds the
// fault-isolation boundary (if the wrapper file is missing, an exception
// thrown here returns the fallback list, not a 500).
export const AGY_FALLBACK_MODELS: readonly string[] = ['gemini-3.5-flash'];

export async function listAgyModels(): Promise<ModelInfo[]> {
  const wrapper = env.agyWrapper ?? defaultAgyWrapperPath();
  try {
    const proc = Bun.spawn([wrapper, '--list-models'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const text = await new Response(proc.stdout as ReadableStream<Uint8Array>)
      .text()
      .catch(() => '');
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      return fallback();
    }
    const ids = parseModelList(text);
    if (ids.length === 0) return fallback();
    return ids.map((id) => ({ id, source: 'probe' }));
  } catch {
    return fallback();
  }
}

export function parseModelList(text: string): string[] {
  // Accept either a plain newline-delimited list (the wrapper's current
  // format) or a JSON array of objects with `id` strings (an anticipated
  // future shape if agy adds a `models list --json` subcommand). We try
  // JSON first; if it doesn't parse, we treat the text as a plain list.
  const trimmed = text.trim();
  if (!trimmed) return [];
  // JSON path
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .map((m) => {
            if (typeof m === 'string') return m;
            if (m && typeof m === 'object' && 'id' in m) {
              const id = (m as { id: unknown }).id;
              return typeof id === 'string' ? id : '';
            }
            return '';
          })
          .filter((s) => s.length > 0);
      }
      if (parsed && typeof parsed === 'object' && 'models' in parsed) {
        const arr = (parsed as { models: unknown }).models;
        if (Array.isArray(arr)) {
          return arr
            .map((m) =>
              typeof m === 'string'
                ? m
                : m && typeof m === 'object' && 'id' in m && typeof (m as { id: unknown }).id === 'string'
                  ? ((m as { id: string }).id)
                  : '',
            )
            .filter((s) => s.length > 0);
        }
      }
    } catch {
      // Fall through to plain-list parsing.
    }
  }
  // Plain-list path: one id per line.
  return trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
}

function fallback(): ModelInfo[] {
  return AGY_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' }));
}
