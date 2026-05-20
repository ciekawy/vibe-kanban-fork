#!/usr/bin/env bash
# codex-exec.sh — wrapper around OpenAI's Codex CLI (`codex`, v0.130.0+)
# for headless agent-driven invocations from HoliChat (agent-shell backend).
#
# Companion spike: .holicode/specs/agent-shell/spike-codex-cli-adapter.md
# Tracking issue: VIB-195
#
# Modes:
#   default        Run `codex exec --json "$PROMPT"` and print JSONL events to
#                  stdout (one event per line).
#   --list-models  Print a newline-delimited model list. Today (codex 0.130.0)
#                  the canonical surface is `~/.codex/models_cache.json` (a
#                  full provider-listed cache). When the cache is missing or
#                  unreadable, exits non-zero so the backend's
#                  `listCodexModels()` falls through to the hardcoded fallback
#                  list (`gpt-5.4`, `gpt-5.5`, `o3`).
#
# Safety:
#   * No tokens passed on argv — codex reads its own credentials from
#     `~/.codex/auth.json` (ChatGPT OAuth) or `$OPENAI_API_KEY` (env).
#   * Wrapper refuses to print credentials.
#
# Why a wrapper at all (not a direct spawn from the backend)?
#   * Single point to add safety / flag normalisation as codex evolves.
#   * Matches DCE recipe pattern (VIB-188) + agy-exec.sh pattern (VIB-191).
#   * Lets us add a future PTY wrap (e.g. for any TUI subcommand) without
#     touching backend code.

set -euo pipefail

# ---------- defaults ----------
PROMPT=""
CWD=""
MODEL=""
EFFORT=""
SANDBOX="workspace-write"
LIST_MODELS=0
CODEX_BIN="${CODEX_BIN:-codex}"

# Fallback model list — used when --list-models is invoked AND the
# `~/.codex/models_cache.json` probe fails. Kept tight: just the canonical
# defaults of the GPT-5 family + o3 reasoning. The runtime probe surfaces
# the full cache verbatim when present (200+ entries on a fresh workspace),
# so this fallback is only the safety net for a brand-new install.
DEFAULT_MODEL_FALLBACK=("gpt-5.4" "gpt-5.5" "o3")

# ---------- helpers ----------
log() { printf '[codex-wrapper] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

usage() {
  cat <<'USAGE'
Usage: codex-exec.sh --prompt "<text>" [--cwd DIR] [--model ID] [--effort LEVEL] [--sandbox MODE]
       codex-exec.sh --list-models

Required (default mode):
  --prompt TEXT             Prompt to send to codex exec.

Optional (default mode):
  --cwd DIR                 Run codex with this working directory.
  --model ID                Pass `-m ID` to codex (overrides ~/.codex/config.toml default).
  --effort LEVEL            Pass `-c model_reasoning_effort=<level>` (minimal|low|medium|high).
                            The string `off` is a sentinel — drops the flag for this turn
                            even when CODEX_EFFORT env is set.
  --sandbox MODE            Pass `-s MODE`. Defaults to workspace-write.
                            One of: read-only, workspace-write, danger-full-access.

Other modes:
  --list-models             Read ~/.codex/models_cache.json and print one model id per line.
                            Exits 3 with no stdout if the cache is missing — the backend
                            then uses its hardcoded fallback list.

Environment:
  CODEX_BIN                 Override path to the codex binary (default: codex on PATH).

Authentication:
  codex uses ~/.codex/auth.json (ChatGPT OAuth) or $OPENAI_API_KEY. Run
  `codex login` once on a fresh workspace; the wrapper does not touch
  credentials.

Examples:
  ./codex-exec.sh --prompt "say hi"
  ./codex-exec.sh --prompt "summarize this repo" --cwd /tmp/some-repo --effort high
  ./codex-exec.sh --list-models
USAGE
}

# ---------- arg parse ----------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --prompt)         PROMPT="$2"; shift 2;;
    --cwd)            CWD="$2"; shift 2;;
    --model)          MODEL="$2"; shift 2;;
    --effort)         EFFORT="$2"; shift 2;;
    --sandbox)        SANDBOX="$2"; shift 2;;
    --list-models)    LIST_MODELS=1; shift;;
    -h|--help)        usage; exit 0;;
    *)                die "unknown flag: $1 (try --help)";;
  esac
done

# ---------- bin probe ----------
if ! command -v "$CODEX_BIN" >/dev/null 2>&1; then
  die "codex binary not found on PATH (CODEX_BIN=$CODEX_BIN). Install: see https://github.com/openai/codex"
fi

# ---------- list-models mode ----------
if [[ $LIST_MODELS -eq 1 ]]; then
  # Probe attempt: parse ~/.codex/models_cache.json (canonical surface in
  # codex 0.130.0). The file is a JSON object keyed by provider name; each
  # value is { "models": [ { "id": "..." }, ... ] } shape. We extract every
  # `id` from every provider with `jq` when available, else a Python
  # fallback, else fail through to the hardcoded list.
  #
  # We deliberately don't `codex models list` — codex 0.130.0 has no such
  # subcommand, and any model-related subcommand is provider-config not
  # discovery.
  CACHE="${CODEX_HOME:-$HOME/.codex}/models_cache.json"
  if [[ -r "$CACHE" ]]; then
    probe_out=""
    if command -v jq >/dev/null 2>&1; then
      # codex 0.130.0 shape: `{ models: [ { slug: "gpt-5.5", ... }, ... ] }`.
      # We filter to entries with `visibility == "list"` so internal/hidden
      # variants stay hidden (matches codex CLI's own model picker). The
      # `// empty` guards against entries missing the field — robust to the
      # cache evolving across codex versions.
      probe_out="$(jq -r '
        .models[]
        | select((.visibility // "list") == "list")
        | (.slug // .id // empty)
      ' "$CACHE" 2>/dev/null || true)"
    elif command -v python3 >/dev/null 2>&1; then
      probe_out="$(python3 - <<'PY' "$CACHE" 2>/dev/null || true
import json, sys
try:
    with open(sys.argv[1]) as f:
        data = json.load(f)
except Exception:
    sys.exit(0)
ids = []
for m in data.get('models') or []:
    if not isinstance(m, dict):
        continue
    if m.get('visibility', 'list') != 'list':
        continue
    slug = m.get('slug') or m.get('id')
    if isinstance(slug, str) and slug:
        ids.append(slug)
seen = set()
for i in ids:
    if i in seen:
        continue
    seen.add(i)
    print(i)
PY
)"
    fi
    if [[ -n "$probe_out" ]]; then
      printf '%s\n' "$probe_out"
      exit 0
    fi
    log "models_cache.json present but yielded no ids — signalling fallback via exit 3"
    exit 3
  fi
  # Cache missing — signal fallback per the agy-wrapper pattern: non-zero
  # exit + empty stdout. The backend's `listCodexModels()` reads stdout
  # as the canonical list; empty + non-zero = "no probe; use fallback".
  log "no models_cache.json at $CACHE — signalling fallback via exit 3"
  log "  (operator-visible fallback list: ${DEFAULT_MODEL_FALLBACK[*]})"
  exit 3
fi

# ---------- default (exec) mode ----------
if [[ -z "$PROMPT" ]]; then
  usage
  die "--prompt is required in default mode"
fi

# Required headless flags. `--json` for JSONL events on stdout;
# `--dangerously-bypass-approvals-and-sandbox` so codex doesn't block on
# approval prompts; `--skip-git-repo-check` so cwd doesn't have to be a
# git root; `--sandbox <mode>` to scope filesystem writes.
CODEX_ARGS=(
  "exec"
  "--json"
  "--dangerously-bypass-approvals-and-sandbox"
  "--skip-git-repo-check"
  "--sandbox" "$SANDBOX"
)

if [[ -n "$MODEL" ]]; then
  CODEX_ARGS+=("-m" "$MODEL")
fi

# Reasoning effort: pass through as `-c model_reasoning_effort="<level>"`.
# `off` sentinel skips the flag entirely. Unknown values are passed
# through verbatim — codex will error if it doesn't recognise them,
# which surfaces in stderr → RunError (deliberate: we don't want to
# silently drop typos).
if [[ -n "$EFFORT" && "$EFFORT" != "off" ]]; then
  CODEX_ARGS+=("-c" "model_reasoning_effort=\"$EFFORT\"")
fi

CODEX_ARGS+=("$PROMPT")

# cd into target if requested. Subshell keeps caller env clean.
if [[ -n "$CWD" ]]; then
  if ! cd "$CWD"; then
    die "cwd not accessible: $CWD"
  fi
fi

# Close stdin from /dev/null so codex doesn't hang on "Reading additional
# input from stdin..." (observed in interactive shells). exec replaces
# this shell with codex; stderr/stdout pass through unchanged.
exec "$CODEX_BIN" "${CODEX_ARGS[@]}" < /dev/null
