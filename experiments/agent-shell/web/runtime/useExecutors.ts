// VIB-197 — fetch the runtime executor registry from
// `GET /api/executors` on mount. The hook returns a coarse
// `'loading' | 'ready' | 'error'` state plus the list. The picker UI
// dims rows where `installed === false` or `supported === false`, and
// hides the executor selector entirely while loading (no flash of an
// incomplete picker on slow networks).
//
// One-shot fetch with no polling — the registry is process-stable from
// the server's POV (binary detection caches for the process lifetime);
// a reload-refresh on the client mirrors the user's mental model
// ("I just installed codex, reload the page").

import { useEffect, useState } from "react";

export type ExecutorName = "claude" | "agy" | "codex" | "opencode";

export interface ExecutorModel {
  id: string;
  source: "probe" | "fallback";
}

export interface Executor {
  name: ExecutorName;
  label: string;
  installed: boolean;
  version: string | undefined;
  supported: boolean;
  models: ExecutorModel[];
}

export type ExecutorsLoadState = "loading" | "ready" | "error";

export interface UseExecutorsResult {
  state: ExecutorsLoadState;
  executors: Executor[];
}

export function useExecutors(): UseExecutorsResult {
  const [state, setState] = useState<ExecutorsLoadState>("loading");
  const [executors, setExecutors] = useState<Executor[]>([]);

  useEffect(() => {
    let aborted = false;
    void (async () => {
      try {
        const res = await fetch("/api/executors");
        if (aborted) return;
        if (!res.ok) {
          setState("error");
          return;
        }
        const body = (await res.json()) as { executors?: Executor[] };
        if (aborted) return;
        if (Array.isArray(body.executors)) {
          setExecutors(body.executors);
          setState("ready");
        } else {
          setState("error");
        }
      } catch {
        if (!aborted) setState("error");
      }
    })();
    return () => {
      aborted = true;
    };
  }, []);

  return { state, executors };
}
