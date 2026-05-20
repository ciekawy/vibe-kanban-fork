#!/usr/bin/env bash
# agy-exec.sh — wrapper around Google's Antigravity CLI (`agy`, v1.0.0+)
# for headless agent-driven invocations from HoliChat (agent-shell backend).
#
# Companion recipe: .holicode/specs/agent-shell/spike-antigravity-cli-adapter.md
# Tracking issue: VIB-191
#
# Modes:
#   default        Run `agy --print "$PROMPT"` and print plain-text response.
#   --list-models  Print a newline-delimited model list. v1.0.0 of agy has
#                  no native model-list surface, so this prints the
#                  hardcoded fallback (`gemini-3.5-flash`) and exits 0 with
#                  a non-zero exit when the underlying probe is later
#                  available and fails. Today's behaviour is always-fallback.
#
# Safety:
#   * No tokens passed on argv — agy reads its own credentials from the
#     system keyring (`~/.config/agy/`, `~/.antigravity/`, etc.).
#   * Wrapper refuses to print credentials.
#
# Why a wrapper at all (not a direct spawn from the backend)?
#   * Single point to add safety / flag normalisation as agy evolves.
#   * Matches DCE recipe pattern (VIB-188) — keeps agent-shell server code
#     executor-shape-agnostic; the wrapper hides argv quirks.
#   * Lets us add a future PTY wrap (e.g. for TUI subcommands) without
#     touching backend code.

set -euo pipefail

# ---------- defaults ----------
PROMPT=""
CWD=""
CONVERSATION_ID=""
PRINT_TIMEOUT="5m"
LIST_MODELS=0
AGY_BIN="${AGY_BIN:-agy}"

# Fallback models — used when --list-models is invoked AND the binary
# exposes no native model surface (agy 1.0.0). When future agy releases
# add `agy models list` (or similar), the probe in this wrapper should
# attempt it first and fall through to this list ONLY on probe failure.
# Today's behaviour: always fallback. Document as upstream gap.
DEFAULT_MODEL_FALLBACK=("gemini-3.5-flash")

# ---------- helpers ----------
log() { printf '[agy-wrapper] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

usage() {
  cat <<'USAGE'
Usage: agy-exec.sh --prompt "<text>" [--cwd DIR] [--conversation ID] [--print-timeout DUR]
       agy-exec.sh --list-models

Required (default mode):
  --prompt TEXT             Prompt to send to agy --print.

Optional (default mode):
  --cwd DIR                 Run agy with this working directory (no env passthrough
                            beyond inherited env). agy itself receives no --add-dir
                            here — workspace addition is the backend's responsibility
                            once it integrates --add-dir support.
  --conversation ID         Resume an existing agy conversation by ID.
  --print-timeout DUR       agy's --print-timeout value (default: 5m, per agy 1.0.0).

Other modes:
  --list-models             Probe agy for a runtime model list. Today (agy 1.0.0)
                            this prints the hardcoded fallback because agy exposes
                            no headless model-list surface. Newline-delimited.

Environment:
  AGY_BIN                   Override path to the agy binary (default: agy on PATH).

Examples:
  ./agy-exec.sh --prompt "say hi"
  ./agy-exec.sh --prompt "summarize this repo" --cwd /tmp/some-repo
  ./agy-exec.sh --list-models
USAGE
}

# ---------- arg parse ----------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --prompt)         PROMPT="$2"; shift 2;;
    --cwd)            CWD="$2"; shift 2;;
    --conversation)   CONVERSATION_ID="$2"; shift 2;;
    --print-timeout)  PRINT_TIMEOUT="$2"; shift 2;;
    --list-models)    LIST_MODELS=1; shift;;
    -h|--help)        usage; exit 0;;
    *)                die "unknown flag: $1 (try --help)";;
  esac
done

# ---------- bin probe ----------
if ! command -v "$AGY_BIN" >/dev/null 2>&1; then
  die "agy binary not found on PATH (AGY_BIN=$AGY_BIN). Install: curl -fsSL https://antigravity.google/cli/install.sh | bash"
fi

# ---------- list-models mode ----------
if [[ $LIST_MODELS -eq 1 ]]; then
  # Probe attempt: try `agy models list --json` first; agy 1.0.0 has no
  # such subcommand and any model-related subcommand opens a bubbletea
  # TUI under TTY-less conditions. We probe defensively in case a future
  # agy release adds a headless surface.
  #
  # Probe is wrapped in `|| true` because the failure IS the expected path
  # today — we don't want set -e to abort.
  probe_out="$(
    {
      "$AGY_BIN" models list --json 2>/dev/null \
        || "$AGY_BIN" --list-models 2>/dev/null \
        || true
    } | head -1024
  )"
  if [[ -n "$probe_out" ]] && printf '%s' "$probe_out" | grep -qE 'gemini|model'; then
    # Probe succeeded — surface verbatim. Format is whatever agy returns;
    # caller is responsible for parsing it. We don't try to normalise here
    # because we have no examples to validate against yet.
    printf '%s\n' "$probe_out"
    exit 0
  fi
  # Probe failed. VIB-191 round-1 review finding #3: signal fallback via
  # non-zero exit so the backend's `listAgyModels()` can tag the resulting
  # hardcoded list as `source: 'fallback'`. The wrapper deliberately does
  # NOT print to stdout in this branch — the backend reads stdout as the
  # canonical model list, and an empty stdout + non-zero exit is the
  # unambiguous "no headless surface" signal. The hardcoded fallback list
  # lives in `executor-models.ts:AGY_FALLBACK_MODELS` (single source of
  # truth); the `DEFAULT_MODEL_FALLBACK` array in this wrapper is kept only
  # for CLI ergonomics (operators running the wrapper directly with
  # `--list-models` may still want to see the fallback list).
  log "no headless model surface in agy 1.0.0 — signalling fallback via exit 3"
  log "  (operator-visible fallback list: ${DEFAULT_MODEL_FALLBACK[*]})"
  exit 3
fi

# ---------- default (print) mode ----------
[[ -n "$PROMPT" ]] || { usage; die "--prompt is required in default mode"; }

AGY_ARGS=("--print" "$PROMPT" "--print-timeout" "$PRINT_TIMEOUT")
if [[ -n "$CONVERSATION_ID" ]]; then
  AGY_ARGS+=("--conversation" "$CONVERSATION_ID")
fi

# cd into target if requested. We use a subshell so the calling environment
# is untouched. Note: agy uses CWD for workspace context; --add-dir is left
# to the backend if/when it wants to pass extra dirs.
if [[ -n "$CWD" ]]; then
  cd "$CWD" || die "cwd not accessible: $CWD"
fi

# Run agy. stdout is plain text (no JSON). stderr surfaces auth / rate-limit
# errors. Exit code propagates.
exec "$AGY_BIN" "${AGY_ARGS[@]}"
