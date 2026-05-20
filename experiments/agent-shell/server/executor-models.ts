// VIB-191 — runtime model discovery per executor.
// VIB-197 — extended to all executors so the registry endpoint serves a
// uniform per-executor `models: ModelInfo[]` shape regardless of which
// CLI is selected.
//
// Design principle (from VIB-191 addendum): UI model pickers MUST NOT
// hardcode a build-pinned list. Each executor adapter probes the installed
// CLI for its model surface at runtime; we fall back to a small hardcoded
// list ONLY when the probe fails (network down, binary missing, unexpected
// output format).
//
// Per-executor seams:
//   - `listClaudeModels()` — claude CLI has no `--list-models`, so this
//     returns the canonical 3-model fallback list tagged `source: 'fallback'`.
//     A future claude release that adds a probe surface would update this.
//   - `listAgyModels()` — probes via `.holicode/scripts/agy-exec.sh
//     --list-models` (which itself falls back to `["gemini-3.5-flash"]`
//     because agy 1.0.0 has no headless model surface).
//   - `listCodexModels()` / `listOpenCodeModels()` — stubs returning
//     `[]` until VIB-195 / VIB-196 land. The picker UI dims executors
//     with no models (or no `supported: true` flag from the registry).

import { resolve } from "node:path";
import { env } from "./env.ts";

export interface ModelInfo {
  id: string;
  // Free-form provenance — useful for the UI to surface "auto-discovered
  // from `agy`" vs "static fallback" without inspecting the array length.
  source: "probe" | "fallback";
}

function defaultAgyWrapperPath(): string {
  return resolve(
    import.meta.dir,
    "..",
    "..",
    "..",
    ".holicode/scripts/agy-exec.sh",
  );
}

function defaultCodexWrapperPath(): string {
  return resolve(
    import.meta.dir,
    "..",
    "..",
    "..",
    ".holicode/scripts/codex-exec.sh",
  );
}

// Run the agy wrapper's --list-models mode and parse newline-delimited
// model ids. Failures (binary missing, non-zero exit, empty output, parse
// error) fall through to `AGY_FALLBACK_MODELS`. The wrapper itself already
// implements the same fallback semantically — this layer adds the
// fault-isolation boundary (if the wrapper file is missing, an exception
// thrown here returns the fallback list, not a 500).
export const AGY_FALLBACK_MODELS: readonly string[] = ["gemini-3.5-flash"];

export async function listAgyModels(): Promise<ModelInfo[]> {
  const wrapper = env.agyWrapper ?? defaultAgyWrapperPath();
  try {
    const proc = Bun.spawn([wrapper, "--list-models"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const text = await new Response(proc.stdout as ReadableStream<Uint8Array>)
      .text()
      .catch(() => "");
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      return fallback();
    }
    const ids = parseModelList(text);
    if (ids.length === 0) return fallback();
    return ids.map((id) => ({ id, source: "probe" }));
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
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .map((m) => {
            if (typeof m === "string") return m;
            if (m && typeof m === "object" && "id" in m) {
              const id = (m as { id: unknown }).id;
              return typeof id === "string" ? id : "";
            }
            return "";
          })
          .filter((s) => s.length > 0);
      }
      if (parsed && typeof parsed === "object" && "models" in parsed) {
        const arr = (parsed as { models: unknown }).models;
        if (Array.isArray(arr)) {
          return arr
            .map((m) =>
              typeof m === "string"
                ? m
                : m &&
                    typeof m === "object" &&
                    "id" in m &&
                    typeof (m as { id: unknown }).id === "string"
                  ? (m as { id: string }).id
                  : "",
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
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

function fallback(): ModelInfo[] {
  return AGY_FALLBACK_MODELS.map((id) => ({ id, source: "fallback" }));
}

// ─────────────────────────────────────────────────────────────────────
// VIB-195 — codex CLI runtime model discovery.
//
// The wrapper's `--list-models` mode parses `~/.codex/models_cache.json`
// (the codex CLI's own cached model catalogue from the OpenAI API) and
// prints one slug per line. When the cache is missing or unparseable,
// the wrapper exits non-zero with empty stdout — same fallback signal
// as the agy wrapper. The fallback list below is tight: the canonical
// GPT-5 family defaults + o3 reasoning. The runtime probe surfaces the
// full cache verbatim when present.

export const CODEX_FALLBACK_MODELS: readonly string[] = [
  "gpt-5.4",
  "gpt-5.5",
  "o3",
];

export async function listCodexModels(): Promise<ModelInfo[]> {
  const wrapper = env.codexWrapper ?? defaultCodexWrapperPath();
  try {
    const proc = Bun.spawn([wrapper, "--list-models"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const text = await new Response(proc.stdout as ReadableStream<Uint8Array>)
      .text()
      .catch(() => "");
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      return codexFallback();
    }
    const ids = parseModelList(text);
    if (ids.length === 0) return codexFallback();
    return ids.map((id) => ({ id, source: "probe" }));
  } catch {
    return codexFallback();
  }
}

function codexFallback(): ModelInfo[] {
  return CODEX_FALLBACK_MODELS.map((id) => ({ id, source: "fallback" }));
}

// VIB-197 — Claude model list. The `claude` CLI has no `--list-models`
// (verified manually against the installed 1.x build), so we surface the
// canonical 3-model allow-list as `source: 'fallback'`. This mirrors
// `ALLOWED_MODELS` in `routes.ts`; the constants are kept in sync as a
// follow-up — `ALLOWED_MODELS` is the security boundary, this is the UI
// surface. A future probe-capable claude release would replace this.
export const CLAUDE_FALLBACK_MODELS: readonly string[] = [
  'claude-opus-4-7',
  'claude-sonnet-4-6',
  'claude-haiku-4-5-20251001',
];

export async function listClaudeModels(): Promise<ModelInfo[]> {
  return CLAUDE_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' }));
}

// VIB-197 — Codex stub. Empty until VIB-195 lands its adapter and a probe
// surface. The picker UI shows the executor row dimmed when
// `models.length === 0 || !supported`.
export async function listCodexModels(): Promise<ModelInfo[]> {
  return [];
}

// VIB-196 — opencode model probe + fallback. The wrapper's --list-models
// mode forwards `opencode models` verbatim (newline-delimited
// `<provider>/<model>` ids). Probe failures (binary missing, non-zero
// exit, empty output) fall through to OPENCODE_FALLBACK_MODELS so the
// UI picker still has a usable list. Named `listOpenCodeModels` (capital C)
// to match registry import contract from VIB-197.
export const OPENCODE_FALLBACK_MODELS: readonly string[] = [
  'openai/gpt-5.4-mini',
  'openai/gpt-5.4',
  'anthropic/claude-opus-4-7',
  'anthropic/claude-sonnet-4-6',
];

function defaultOpencodeWrapperPath(): string {
  return resolve(
    import.meta.dir,
    '..',
    '..',
    '..',
    '.holicode/scripts/opencode-exec.sh',
  );
}

export async function listOpenCodeModels(): Promise<ModelInfo[]> {
  const wrapper = env.opencodeWrapper ?? defaultOpencodeWrapperPath();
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
      return opencodeFallback();
    }
    const ids = parseModelList(text);
    if (ids.length === 0) return opencodeFallback();
    return ids.map((id) => ({ id, source: 'probe' }));
  } catch {
    return opencodeFallback();
  }
}

function opencodeFallback(): ModelInfo[] {
  return OPENCODE_FALLBACK_MODELS.map((id) => ({ id, source: 'fallback' }));
}
}
