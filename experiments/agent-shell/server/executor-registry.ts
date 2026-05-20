// VIB-197 — runtime executor discovery.
//
// `GET /api/executors` consumes this module. The picker UI calls the
// endpoint once on load to render available executors and their models.
//
// Detection strategy:
//   1. `Bun.which(<bin>)` — single stat per executor (cached for the
//      process lifetime; this is allowed to be stale across `which`
//      installs because the user can refresh the page to re-probe).
//   2. Best-effort `<bin> --version` with a 1s timeout. Any failure
//      (binary missing, hangs, exits non-zero, prints garbage) →
//      `version: undefined` so the registry endpoint NEVER hangs.
//   3. Per-executor model list via `executor-models.ts` (each adapter
//      probes its own CLI; failures fall back to a small hardcoded
//      list per the dynamic-model-discovery convention).
//
// `supported` is a v1 hardcoded gate: `claude` + `agy` are dispatchable
// today (`spawn.ts` / `spawn-agy.ts`); `codex` (VIB-195) and `opencode`
// (VIB-196) are detected so the picker can render them dimmed, but the
// route layer rejects them in `POST /api/sessions { executor }`. Once
// the sibling adapters merge they flip `supported: true` here.

import { env } from './env.ts';
import {
  listAgyModels,
  listClaudeModels,
  listCodexModels,
  listOpenCodeModels,
  type ModelInfo,
} from './executor-models.ts';

export type ExecutorName = 'claude' | 'agy' | 'codex' | 'opencode';

export interface ExecutorInfo {
  name: ExecutorName;
  label: string;
  installed: boolean;
  version: string | undefined;
  // True when `spawnX()` exists for this executor and the route layer
  // accepts it as a session `executor` field. Detected-but-unsupported
  // executors (binary present, adapter pending) render dimmed in the
  // picker.
  supported: boolean;
  models: ModelInfo[];
}

interface ExecutorSpec {
  name: ExecutorName;
  label: string;
  supported: boolean;
  // The binary name to probe via `Bun.which`. For `claude` we honour
  // `env.claudeBin` so a custom CLAUDE_BIN keeps working.
  binary: string;
  listModels: () => Promise<ModelInfo[]>;
}

function buildSpecs(): ExecutorSpec[] {
  return [
    {
      name: 'claude',
      label: 'Claude',
      supported: true,
      binary: env.claudeBin,
      listModels: listClaudeModels,
    },
    {
      name: 'agy',
      label: 'Antigravity (agy)',
      supported: true,
      // The wrapper itself is what we spawn (`.holicode/scripts/agy-exec.sh`),
      // but for the installed-status badge the user cares about the
      // underlying CLI being on PATH.
      binary: 'agy',
      listModels: listAgyModels,
    },
    {
      name: 'codex',
      // Pending VIB-195 — flip `supported: true` when the adapter lands.
      label: 'Codex',
      supported: false,
      binary: 'codex',
      listModels: listCodexModels,
    },
    {
      name: 'opencode',
      // Pending VIB-196 — flip `supported: true` when the adapter lands.
      label: 'OpenCode',
      supported: false,
      binary: 'opencode',
      listModels: listOpenCodeModels,
    },
  ];
}

// Process-lifetime caches. `installedCache` survives the request; the
// caller can refresh the picker via a page reload (cheap) — but a long-
// running dev server doesn't re-stat on every endpoint hit.
const installedCache = new Map<string, string | undefined>();
const versionCache = new Map<string, string | undefined>();

function whichCached(binary: string): string | undefined {
  if (installedCache.has(binary)) return installedCache.get(binary);
  // `Bun.which` returns `null` on miss; normalise to `undefined`.
  const path = Bun.which(binary) ?? undefined;
  installedCache.set(binary, path);
  return path;
}

async function probeVersion(
  binary: string,
  path: string,
): Promise<string | undefined> {
  if (versionCache.has(binary)) return versionCache.get(binary);
  const v = await runVersion(path);
  versionCache.set(binary, v);
  return v;
}

async function runVersion(path: string): Promise<string | undefined> {
  try {
    const proc = Bun.spawn([path, '--version'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    // Hard 1s timeout — a hung binary cannot stall the registry endpoint.
    const timeout = new Promise<undefined>((resolve) => {
      setTimeout(() => {
        try {
          proc.kill('SIGTERM');
        } catch {
          /* already exited */
        }
        resolve(undefined);
      }, 1000);
    });
    const exited = (async () => {
      const code = await proc.exited;
      if (code !== 0) return undefined;
      const out = await new Response(
        proc.stdout as ReadableStream<Uint8Array>,
      )
        .text()
        .catch(() => '');
      // Versions are short single-line strings ("1.2.3"). Trim hard and
      // cap so a misbehaving binary can't smuggle MB of text into the
      // JSON payload.
      const line = out.split('\n')[0]?.trim() ?? '';
      return line.length > 0 ? line.slice(0, 80) : undefined;
    })();
    return await Promise.race([exited, timeout]);
  } catch {
    return undefined;
  }
}

export async function listExecutors(): Promise<ExecutorInfo[]> {
  const specs = buildSpecs();
  return Promise.all(
    specs.map(async (spec): Promise<ExecutorInfo> => {
      const path = whichCached(spec.binary);
      const installed = path !== undefined;
      const version = installed
        ? await probeVersion(spec.binary, path)
        : undefined;
      // Probing models is independent of `installed` — for stubs (codex,
      // opencode) the model fn returns an empty array; for claude it
      // returns the canonical 3-model fallback list. Failures are
      // already swallowed inside each per-executor probe.
      const models = await spec.listModels().catch(() => []);
      return {
        name: spec.name,
        label: spec.label,
        installed,
        version,
        supported: spec.supported,
        models,
      };
    }),
  );
}

// Test-only escape hatch — the probe caches would otherwise leak state
// between unit tests sharing the same process.
export const __executorRegistryTestOnly = {
  resetCaches(): void {
    installedCache.clear();
    versionCache.clear();
  },
};

// VIB-197 — set of executors the route layer accepts as a `Session.executor`
// value. Mirrors `supported: true` rows above; centralised so the route
// validator and the registry can't drift.
export const SUPPORTED_EXECUTORS: ReadonlySet<ExecutorName> = new Set([
  'claude',
  'agy',
]);

export function isSupportedExecutor(value: unknown): value is ExecutorName {
  return (
    typeof value === 'string' &&
    SUPPORTED_EXECUTORS.has(value as ExecutorName)
  );
}
