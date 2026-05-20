#!/usr/bin/env bash
# opencode-exec.sh — wrapper around sst/opencode CLI (v1.15.x+) for headless
# agent-driven invocations from HoliChat (agent-shell backend).
#
# Companion recipe: .holicode/specs/agent-shell/spike-opencode-cli-adapter.md
# Tracking issue: VIB-196
# Sibling pattern: .holicode/scripts/agy-exec.sh (VIB-191/193/194)
#
# Modes:
#   default        Run `opencode run --format json "$PROMPT"` and stream
#                  newline-delimited JSON events to stdout. The backend
#                  consumes this stream via the same LineBuffer +
#                  parser.parseLine pipeline used by Claude.
#   --list-models  Forward `opencode models` verbatim (newline-delimited
#                  `<provider>/<model>` ids). Exit 0 with the list on
#                  success, exit 3 with empty stdout on probe failure
#                  (mirrors agy-exec.sh's fallback signalling).
#
# Safety:
#   * No tokens passed on argv — opencode reads its own credentials from
#     `~/.local/share/opencode/auth.json` (per-provider).
#   * Wrapper refuses to print credentials.
#
# Why a wrapper at all (not a direct spawn from the backend)?
#   * Single point to normalise flags (e.g. always `--format json` +
#     `--dangerously-skip-permissions` for headless invocation).
#   * Matches the agy + DCE wrapper pattern (VIB-191 / VIB-188) — keeps
#     agent-shell server code executor-shape-agnostic.
#   * Lets us add a future PTY wrap or `opencode serve` switch without
#     touching backend code.
#
# Bash safety note (VIB-188 carry-over):
#   * Use `if/then/fi` rather than `[[ test ]] && cmd` as the last
#     statement of a function or the script — under `set -e` a failing
#     test in that form propagates and aborts the caller.

set -euo pipefail

# ---------- defaults ----------
PROMPT=""
CWD=""
SESSION_ID=""
MODEL=""
VARIANT=""
THINKING=0
LIST_MODELS=0
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"

# Fallback models — used when --list-models is invoked AND the probe to
# `opencode models` fails. Picked to span the most common provider/model
# pairs operators will have authenticated. The backend's listOpencodeModels()
# in executor-models.ts is the single source of truth; this array is kept
# only for CLI ergonomics (operators running the wrapper directly with
# `--list-models` still see a sane fallback list).
DEFAULT_MODEL_FALLBACK=(
  "openai/gpt-5.4-mini"
  "openai/gpt-5.4"
  "anthropic/claude-opus-4-7"
  "anthropic/claude-sonnet-4-6"
)

# ---------- helpers ----------
log() { printf '[opencode-wrapper] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

usage() {
  cat <<'USAGE'
Usage: opencode-exec.sh --prompt "<text>" [--cwd DIR] [--session ID] [--model PROVIDER/MODEL] [--variant LEVEL] [--thinking]
       opencode-exec.sh --list-models

Required (default mode):
  --prompt TEXT             Prompt to send to opencode run --format json.

Optional (default mode):
  --cwd DIR                 Run opencode with this working directory.
  --session ID              Resume an existing opencode session by id.
  --model PROVIDER/MODEL    Override the model (e.g. openai/gpt-5.4-mini).
  --variant LEVEL           Provider-specific reasoning effort (high|max|minimal|...).
  --thinking                Emit reasoning events (parallels Claude --effort=high).

Other modes:
  --list-models             Forward `opencode models` verbatim, newline-delimited.

Environment:
  OPENCODE_BIN              Override path to the opencode binary (default: opencode on PATH).

Examples:
  ./opencode-exec.sh --prompt "say hi" --model openai/gpt-5.4-mini
  ./opencode-exec.sh --prompt "summarize this repo" --cwd /tmp/some-repo --thinking
  ./opencode-exec.sh --list-models
USAGE
}

# ---------- arg parse ----------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --prompt)        PROMPT="$2"; shift 2;;
    --cwd)           CWD="$2"; shift 2;;
    --session)       SESSION_ID="$2"; shift 2;;
    --model)         MODEL="$2"; shift 2;;
    --variant)       VARIANT="$2"; shift 2;;
    --thinking)      THINKING=1; shift;;
    --list-models)   LIST_MODELS=1; shift;;
    -h|--help)       usage; exit 0;;
    *)               die "unknown flag: $1 (try --help)";;
  esac
done

# ---------- bin probe ----------
if ! command -v "$OPENCODE_BIN" >/dev/null 2>&1; then
  die "opencode binary not found on PATH (OPENCODE_BIN=$OPENCODE_BIN). Install: curl -fsSL https://opencode.ai/install | bash"
fi

# ---------- list-models mode ----------
if [[ $LIST_MODELS -eq 1 ]]; then
  # Forward `opencode models` verbatim. The probe is wrapped in `|| true`
  # because the failure IS one of the expected paths (no providers
  # authenticated, network down) and we don't want set -e to abort
  # before we can signal fallback via exit 3.
  probe_out="$(
    "$OPENCODE_BIN" models 2>/dev/null || true
  )"
  if [[ -n "$probe_out" ]] && printf '%s' "$probe_out" | grep -qE '/'; then
    # Probe succeeded — at least one provider/model line present.
    printf '%s\n' "$probe_out"
    exit 0
  fi
  # Probe failed. Signal fallback via non-zero exit (mirrors agy-exec.sh
  # behaviour) so the backend's listOpencodeModels() tags the hardcoded
  # list as `source: 'fallback'`. Deliberately empty stdout — the
  # backend reads stdout as the canonical model list, and an empty
  # stdout + non-zero exit is the unambiguous "no headless surface"
  # signal.
  log "opencode models returned no usable list — signalling fallback via exit 3"
  log "  (operator-visible fallback list: ${DEFAULT_MODEL_FALLBACK[*]})"
  exit 3
fi

# ---------- default (run) mode ----------
if [[ -z "$PROMPT" ]]; then
  usage
  die "--prompt is required in default mode"
fi

# Build argv. Always pass --format json (the headless-friendly streaming
# surface) and --dangerously-skip-permissions (we're in batch mode; the
# UI surfaces approval prompts via a separate channel — not in the PoC).
RUN_ARGS=(
  "run"
  "--format" "json"
  "--dangerously-skip-permissions"
)
if [[ -n "$MODEL" ]]; then
  RUN_ARGS+=("--model" "$MODEL")
fi
if [[ -n "$VARIANT" ]]; then
  RUN_ARGS+=("--variant" "$VARIANT")
fi
if [[ $THINKING -eq 1 ]]; then
  RUN_ARGS+=("--thinking")
fi
if [[ -n "$SESSION_ID" ]]; then
  RUN_ARGS+=("--session" "$SESSION_ID")
fi
RUN_ARGS+=("$PROMPT")

# cd into target if requested. We use the parent shell (no subshell) so
# `exec` below replaces this process cleanly. opencode uses CWD for
# workspace context; --dir is left for future per-spawn override.
if [[ -n "$CWD" ]]; then
  cd "$CWD" || die "cwd not accessible: $CWD"
fi

# Run opencode. stdout is line-delimited JSON. stderr surfaces auth /
# rate-limit / provider-down errors and Bun/Vertex ADC noise. Exit code
# propagates.
exec "$OPENCODE_BIN" "${RUN_ARGS[@]}"
