import { resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };

const repoRoot = resolve(import.meta.dir, "..");

// Lazy-read process.env on each access so tests can override values via
// `beforeEach` after the module has been imported.
export const env = {
  get backendPort(): number {
    return Number(process.env.AGENT_SHELL_BACKEND_PORT ?? 5181);
  },
  get frontendPort(): number {
    return Number(process.env.AGENT_SHELL_FRONTEND_PORT ?? 5180);
  },
  get host(): string {
    return process.env.AGENT_SHELL_HOST ?? "localhost";
  },
  get sessionDir(): string {
    return (
      process.env.AGENT_SHELL_SESSION_DIR ?? resolve(repoRoot, ".sessions")
    );
  },
  // VIB-137: optional second session directory pointing at a Vibe Kanban
  // install's `sessions/` root (typically `~/.local/share/vibe-kanban/sessions`
  // on Linux). When set, `GET /api/sessions` enumerates those directories
  // alongside our native sessions, tagging each row with `source: 'vk' |
  // 'native'`. VK sessions are read-only — `POST /api/sessions/:id/messages`
  // returns 403 for any id resolved here. Undefined → VK import disabled
  // (native-only behavior, identical to pre-VIB-137).
  get vkSessionDir(): string | undefined {
    const raw = process.env.AGENT_SHELL_VK_SESSION_DIR;
    if (raw === undefined || raw === "") return undefined;
    return raw;
  },
  // VIB-185 — optional path to VK's SQLite database
  // (`<vk root>/db.v2.sqlite`). When set, the session picker resolves
  // real titles from `sessions.name → workspaces.name → tasks.title →
  // coding_agent_turns.prompt` instead of the `(vk session)` placeholder.
  // When unset and `vkSessionDir` IS set, the resolver infers the path
  // from `vkSessionDir`'s parent (the default `~/.local/share/vibe-kanban/`
  // layout). Set explicitly to point at a non-default install or to ''
  // to disable DB-backed title resolution.
  get vkDbPath(): string | undefined {
    const raw = process.env.AGENT_SHELL_VK_DB_PATH;
    if (raw === undefined) {
      const dir = process.env.AGENT_SHELL_VK_SESSION_DIR;
      if (!dir) return undefined;
      return resolve(dir, "..", "db.v2.sqlite");
    }
    if (raw === "") return undefined;
    return raw;
  },
  // VIB-174 — VK live co-drive. Base URL of the VK HTTP/WS API
  // (typically `http://localhost:3000`). When set together with
  // `vkLiveEnabled`, agent-shell can bind to a live VK session via
  // `?vk-session=<uuid>` URL param and stream events from VK's
  // `normalized-logs/ws` + `approvals/stream/ws` over the existing
  // AG-UI SSE channel. Undefined → live mode disabled; VK ids still
  // surface as read-only history replay (VIB-159).
  get vkApiBase(): string | undefined {
    const raw = process.env.AGENT_SHELL_VK_API_BASE;
    if (raw === undefined || raw === "") return undefined;
    // Strip trailing slash so callers can string-concat paths.
    return raw.replace(/\/$/, "");
  },
  // VIB-174 — feature flag gate. Defaults off so a stray
  // `AGENT_SHELL_VK_API_BASE` doesn't silently flip a normal install
  // into live mode; user has to opt in. Accepts the usual truthy
  // strings (`1`, `true`, `yes`).
  get vkLiveEnabled(): boolean {
    const raw = process.env.AGENT_SHELL_VK_LIVE_ENABLED;
    if (raw === undefined || raw === "") return false;
    return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
  },
  get claudeBin(): string {
    return process.env.CLAUDE_BIN ?? "claude";
  },
  // VIB-191 / VIB-195 / VIB-196 — executor selector. `claude` (default)
  // keeps the existing Claude Code path unchanged. `agy` swaps in the
  // Antigravity CLI via `.holicode/scripts/agy-exec.sh`. `opencode` swaps
  // in the sst/opencode CLI via `.holicode/scripts/opencode-exec.sh`.
  // `codex` swaps in the OpenAI Codex CLI via
  // `.holicode/scripts/codex-exec.sh`. Unknown / empty values fall back
  // to `claude` so a typo can't break the live deployment.
  get executor(): 'claude' | 'agy' | 'opencode' | 'codex' {
    const raw = (process.env.AGENT_SHELL_EXECUTOR ?? '').toLowerCase().trim();
    if (raw === 'agy') return 'agy';
    if (raw === 'opencode') return 'opencode';
    if (raw === 'codex') return 'codex';
    return 'claude';
  },
  // VIB-191 — override path to the agy wrapper script. Defaults to the
  // repo-relative `.holicode/scripts/agy-exec.sh` (resolved in `spawn-agy.ts`).
  // Set to an absolute path for tests that need a stub.
  get agyWrapper(): string | undefined {
    const raw = process.env.AGY_WRAPPER;
    if (raw === undefined || raw === "") return undefined;
    return raw;
  },
  // VIB-193 — override the agy "brain root" directory used by the
  // transcript-tail discovery loop. Defaults to
  // `~/.gemini/antigravity-cli/brain` (resolved in `agy-transcript.ts`).
  // Tests point this at a stub temp dir to exercise the discovery race
  // window + graceful-degradation paths.
  get agyBrainDir(): string | undefined {
    const raw = process.env.AGENT_SHELL_AGY_BRAIN_DIR;
    if (raw === undefined || raw === "") return undefined;
    return raw;
  },
  // VIB-196 — override path to the opencode wrapper script. Defaults
  // to the repo-relative `.holicode/scripts/opencode-exec.sh` (resolved
  // in `spawn-opencode.ts`). Set to an absolute path for tests that
  // need a stub.
  get opencodeWrapper(): string | undefined {
    const raw = process.env.OPENCODE_WRAPPER;
    if (raw === undefined || raw === '') return undefined;
    return raw;
  },
  // VIB-196 — default opencode model (provider-namespaced, e.g.
  // `openai/gpt-5.4-mini`, `anthropic/claude-opus-4-7`,
  // `google-vertex/claude-sonnet-4-6@default`). Per-turn `opts.model`
  // from the UI selector wins over this. Undefined → no `--model`
  // flag passed; opencode's per-host default applies.
  get opencodeModel(): string | undefined {
    const raw = process.env.OPENCODE_MODEL;
    if (raw === undefined || raw === '') return undefined;
    return raw;
  },
  // VIB-196 — opt-in `--thinking` passthrough. When true, the wrapper
  // adds `--thinking` so OpenCode emits `reasoning` events. Mirrors
  // Claude's `--effort` knob role — without it, OpenCode skips
  // reasoning surface for trivial prompts.
  get opencodeThinking(): boolean {
    const raw = process.env.OPENCODE_THINKING;
    if (raw === undefined || raw === '') return false;
    return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
  },
  // VIB-193 — override the dir-discovery timeout for the agy
  // transcript-tail. Defaults to `DEFAULT_DISCOVERY_TIMEOUT_MS` (8000ms,
  // headroom over the observed ~2.2s CLI startup window). Tests set
  // this to a few hundred ms to exercise the graceful-degradation
  // fallback path without waiting the full default.
  get agyDiscoveryTimeoutMs(): number | undefined {
    const raw = process.env.AGENT_SHELL_AGY_DISCOVERY_TIMEOUT_MS;
    if (raw === undefined || raw === "") return undefined;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  },
  get claudeModel(): string | undefined {
    return process.env.CLAUDE_MODEL;
  },
  // VIB-195 — override path to the codex wrapper script. Defaults to the
  // repo-relative `.holicode/scripts/codex-exec.sh` (resolved in
  // `spawn-codex.ts`). Set to an absolute path for tests that need a stub.
  get codexWrapper(): string | undefined {
    const raw = process.env.CODEX_WRAPPER;
    if (raw === undefined || raw === "") return undefined;
    return raw;
  },
  // VIB-195 — default model id for codex. When unset, the wrapper omits
  // `-m` and codex reads its own default from `~/.codex/config.toml`.
  get codexModel(): string | undefined {
    const raw = process.env.CODEX_MODEL;
    if (raw === undefined || raw === "") return undefined;
    return raw;
  },
  // VIB-195 — reasoning effort for codex (`minimal | low | medium | high
  // | xhigh`). Same `off` sentinel as `claudeEffort`. Unknown values are
  // passed through verbatim — codex surfaces its own error via stderr
  // (deliberate: don't silently drop typos).
  get codexEffort(): string | undefined {
    const raw = process.env.CODEX_EFFORT;
    if (raw === undefined || raw === "") return undefined;
    return raw;
  },
  // VIB-195 — sandbox mode for codex (`read-only | workspace-write |
  // danger-full-access`). Defaults to `workspace-write` in the wrapper
  // when unset.
  get codexSandbox(): string | undefined {
    const raw = process.env.CODEX_SANDBOX;
    if (raw === undefined || raw === "") return undefined;
    return raw;
  },
  // VIB-114: opt-in `--effort <level>` passthrough for the spawned `claude`
  // CLI. Whether the model emits `thinking` content blocks is a function of
  // (model × effort × prompt complexity); for trivial prompts at default
  // effort, modern Claude often skips thinking entirely. Setting this to
  // `high` (or `max`) makes thinking reliably observable end-to-end.
  // Undefined → no `--effort` flag passed; CLI default applies.
  //
  // Validated against the issue body's enum (`low | medium | high | xhigh
  // | max`). Unknown values are treated fail-soft — warned once and
  // dropped — so a typo (e.g. `CLAUDE_EFFORT=hgh`) doesn't turn an
  // observability tweak into a turn-time CLI failure. This is an
  // observability knob, not a correctness gate; falling back to the CLI
  // default beats failing the run.
  get claudeEffort(): string | undefined {
    const raw = process.env.CLAUDE_EFFORT;
    if (raw === undefined || raw === "") return undefined;
    if (CLAUDE_EFFORT_VALUES.has(raw)) return raw;
    warnInvalidClaudeEffort(raw);
    return undefined;
  },
  get mockFixture(): string | undefined {
    return process.env.AGENT_SHELL_MOCK_FIXTURE;
  },
  // Per-line replay delay for `spawnFromFixture` (T7). Default `0` keeps the
  // fast single-chunk path so existing unit tests stay sub-millisecond; a
  // positive value paces the fixture line-by-line so the cancel-during-run
  // E2E variant has a real mid-stream window to issue `POST /cancel`.
  get mockDelayMs(): number {
    const raw = process.env.AGENT_SHELL_MOCK_DELAY_MS;
    if (raw === undefined || raw === "") return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  },
  get version(): string {
    return pkg.version as string;
  },
};

// Allowed `claude --effort` values per the VIB-114 issue body. Kept module-
// local so the getter validation and the env unit tests share one source.
const CLAUDE_EFFORT_VALUES = new Set(["low", "medium", "high", "xhigh", "max"]);

// Memoised so a misconfigured CLAUDE_EFFORT only logs once per value per
// process — `env.claudeEffort` is read on every spawn, and we don't want a
// hot loop to flood stderr with the same warning.
const warnedClaudeEffortValues = new Set<string>();
function warnInvalidClaudeEffort(value: string): void {
  if (warnedClaudeEffortValues.has(value)) return;
  warnedClaudeEffortValues.add(value);
  const allowed = [...CLAUDE_EFFORT_VALUES].join(" | ");
  console.warn(
    `[agent-shell] CLAUDE_EFFORT=${JSON.stringify(value)} is not one of {${allowed}}; ignoring and falling back to the CLI default.`,
  );
}

// Test-only escape hatch for the warn-once memo. Module-private state would
// otherwise leak between unit tests run in the same process.
export const __claudeEffortTestOnly = {
  resetWarnings(): void {
    warnedClaudeEffortValues.clear();
  },
};
