#!/usr/bin/env bash
# discord-chat-export.sh — wrapper around DiscordChatExporter (DCE) for
# headless agent-driven archive + attachment export.
#
# Companion recipe: .holicode/docs/discord-chat-export-recipe.md
# Tracking issue: VIB-188
#
# Safety:
#   * Token NEVER passed on argv; loaded from --token-file (gitignored path).
#   * Wrapper refuses to run if --token-file lives under the repo tree.
#   * Output dir contains raw messages; treat as sensitive (private chat data).
#
# Discord ToS: automating a USER token is against Discord ToS and may get the
# account banned. Prefer a BOT token where possible. See recipe doc.

set -euo pipefail

# ---------- defaults ----------
MODE="auto"                 # auto | docker | cli
FORMAT="Json"               # Json | HtmlDark | HtmlLight | PlainText | Csv
TOKEN_FILE=""
CHANNEL=""
OUT_DIR=""
SINCE=""
BEFORE=""
INCLUDE_THREADS="None"      # None | Active | All
PARTITION=""                # e.g. "100" or "10mb"
NO_MEDIA=0
DCE_VERSION="2.47.1"
DCE_DOCKER_IMAGE="tyrrrz/discordchatexporter:stable"
DCE_CLI_DIR="${DCE_CLI_DIR:-$HOME/.cache/discordchatexporter/${DCE_VERSION}}"

# ---------- helpers ----------
log()  { printf '[dce-wrapper] %s\n' "$*" >&2; }
die()  { log "ERROR: $*"; exit 1; }

usage() {
  cat <<'USAGE'
Usage: discord-chat-export.sh --token-file PATH --channel ID --out DIR [options]

Required:
  --token-file PATH   File containing the Discord auth token (one line, no quotes).
                      Must live OUTSIDE the repo. See .holicode/docs/discord-chat-export-recipe.md.
  --channel ID        Discord channel ID (right-click channel in Discord → Copy ID;
                      requires Developer Mode in Settings → Advanced).
  --out DIR           Output directory. Will be created. Layout:
                        DIR/messages.json
                        DIR/attachments/...
                        DIR/index.md

Optional:
  --since YYYY-MM-DD  Only messages after this date (DCE --after).
  --before YYYY-MM-DD Only messages before this date (DCE --before).
  --format FORMAT     One of: Json (default), HtmlDark, HtmlLight, PlainText, Csv.
  --mode MODE         docker | cli | auto (default). docker uses the DCE container;
                      cli uses a self-contained binary downloaded on first run.
  --threads MODE      None (default) | Active | All. Forwarded to --include-threads.
  --partition SPEC    Split output (e.g. "100" messages or "10mb").
  --no-media          Skip downloading attachments/avatars. Default: download.
  --list-channels GID Instead of exporting, list channels in guild GID and exit.
  --help              Show this help.

Environment:
  DCE_CLI_DIR         Override CLI cache dir (default: ~/.cache/discordchatexporter/<ver>).
  HTTP_PROXY / HTTPS_PROXY  Honoured by both modes (forwarded into docker as -e).

Examples:
  # Export last 30 days as JSON with attachments:
  ./discord-chat-export.sh \
      --token-file ~/secrets/discord.token \
      --channel 123456789012345678 \
      --out ./out/discord/vk-general \
      --since 2026-04-18

  # List channels in a guild:
  ./discord-chat-export.sh \
      --token-file ~/secrets/discord.token \
      --list-channels 987654321098765432

ToS WARNING: automating a USER account token is against Discord Terms of Service.
Prefer a BOT token. See .holicode/docs/discord-chat-export-recipe.md § "ToS and risk".
USAGE
}

# ---------- arg parse ----------
LIST_CHANNELS_GUILD=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --token-file)     TOKEN_FILE="$2"; shift 2;;
    --channel)        CHANNEL="$2"; shift 2;;
    --out)            OUT_DIR="$2"; shift 2;;
    --since)          SINCE="$2"; shift 2;;
    --before)         BEFORE="$2"; shift 2;;
    --format)         FORMAT="$2"; shift 2;;
    --mode)           MODE="$2"; shift 2;;
    --threads)        INCLUDE_THREADS="$2"; shift 2;;
    --partition)      PARTITION="$2"; shift 2;;
    --no-media)       NO_MEDIA=1; shift;;
    --list-channels)  LIST_CHANNELS_GUILD="$2"; shift 2;;
    -h|--help)        usage; exit 0;;
    *)                die "unknown flag: $1 (try --help)";;
  esac
done

[[ -n "$TOKEN_FILE" ]] || { usage; die "--token-file is required"; }
[[ -f "$TOKEN_FILE" ]] || die "token file not found: $TOKEN_FILE"

# Refuse to read a token file that lives inside this repo (defence-in-depth
# against accidentally committing it).
repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [[ -n "$repo_root" ]]; then
  abs_token="$(cd "$(dirname "$TOKEN_FILE")" && pwd)/$(basename "$TOKEN_FILE")"
  case "$abs_token" in
    "$repo_root"/*) die "token file is inside the repo ($abs_token); move it elsewhere";;
  esac
fi

DISCORD_TOKEN="$(tr -d '\r\n' < "$TOKEN_FILE")"
[[ -n "$DISCORD_TOKEN" ]] || die "token file is empty"

# ---------- mode resolution ----------
resolve_mode() {
  if [[ "$MODE" != "auto" ]]; then
    echo "$MODE"; return
  fi
  # In auto mode, prefer docker if usable; else fall back to cli.
  if command -v docker >/dev/null 2>&1; then
    # quick liveness probe — `docker info` exits non-zero if daemon unreachable.
    if docker info >/dev/null 2>&1; then
      echo "docker"; return
    fi
  fi
  echo "cli"
}

# ---------- cli mode: ensure self-contained binary ----------
ensure_cli() {
  local exe="$DCE_CLI_DIR/DiscordChatExporter.Cli"
  if [[ -x "$exe" ]]; then echo "$exe"; return; fi

  local arch
  arch="$(uname -m)"
  local rid=""
  case "$arch" in
    x86_64|amd64) rid="linux-x64";;
    aarch64|arm64) rid="linux-arm64";;
    armv7l)       rid="linux-arm";;
    *) die "unsupported arch: $arch";;
  esac
  local url="https://github.com/Tyrrrz/DiscordChatExporter/releases/download/${DCE_VERSION}/DiscordChatExporter.Cli.${rid}.zip"

  mkdir -p "$DCE_CLI_DIR"
  log "downloading DCE ${DCE_VERSION} (${rid}) -> $DCE_CLI_DIR"
  curl -fsSL -o "$DCE_CLI_DIR/dce.zip" "$url" || die "download failed: $url"
  unzip -qo "$DCE_CLI_DIR/dce.zip" -d "$DCE_CLI_DIR"
  rm -f "$DCE_CLI_DIR/dce.zip"
  chmod +x "$exe"
  echo "$exe"
}

# ---------- build dce argv (common to both modes) ----------
# Builds the export argv into bash array DCE_ARGS, then either cli runs it
# directly or docker runs it inside the container.
DCE_ARGS=()
build_export_args() {
  local out_dir="$1"
  DCE_ARGS=(
    "export"
    "--channel" "$CHANNEL"
    "--format" "$FORMAT"
    "--output" "${out_dir}/"
    "--include-threads" "$INCLUDE_THREADS"
    "--respect-rate-limits" "true"
  )
  if [[ $NO_MEDIA -eq 0 ]]; then
    DCE_ARGS+=("--media" "--reuse-media" "--media-dir" "${out_dir}/attachments")
  fi
  # Note: use explicit `if` rather than `[[…]] && cmd` here — under `set -e`,
  # a trailing `[[ -n "" ]] && cmd` returns 1 from the function and aborts
  # the parent. Subtle and easy to reintroduce.
  if [[ -n "$SINCE"     ]]; then DCE_ARGS+=("--after"  "$SINCE");          fi
  if [[ -n "$BEFORE"    ]]; then DCE_ARGS+=("--before" "$BEFORE");         fi
  if [[ -n "$PARTITION" ]]; then DCE_ARGS+=("--partition" "$PARTITION");   fi
  return 0
}

# Run DCE through a PTY when available. DCE uses Spectre.Console, which
# detects no-TTY and silently suppresses errors — including the
# "Authentication token is invalid" message — making agent-driven runs
# debug-hostile. `script -qc CMD /dev/null` fakes a PTY cheaply.
maybe_pty() {
  if command -v script >/dev/null 2>&1; then
    # -e propagates the child's exit code; -f flushes promptly so callers see
    # progress; -q suppresses script's own start/end banner.
    script -qefc "$1" /dev/null
  else
    bash -c "$1"
  fi
}

# Quote argv array safely for shell.
sq() {
  local out=""
  local a
  for a in "$@"; do
    out+="${out:+ }$(printf '%q' "$a")"
  done
  printf '%s' "$out"
}

# ---------- mode: docker ----------
run_docker() {
  local out_dir="$1"
  mkdir -p "$out_dir/attachments"
  build_export_args "/out"
  log "mode=docker image=$DCE_DOCKER_IMAGE"
  local abs; abs="$(cd "$out_dir" && pwd)"
  local cmd
  cmd="DISCORD_TOKEN=$(printf '%q' "$DISCORD_TOKEN") FUCK_RUSSIA=true docker run --rm \
    -e DISCORD_TOKEN -e FUCK_RUSSIA \
    -v $(printf '%q' "$abs"):/out \
    $(printf '%q' "$DCE_DOCKER_IMAGE") $(sq "${DCE_ARGS[@]}")"
  maybe_pty "$cmd"
}

# ---------- mode: cli ----------
run_cli() {
  local out_dir="$1"
  mkdir -p "$out_dir/attachments"
  build_export_args "$out_dir"
  local exe
  exe="$(ensure_cli)"
  log "mode=cli exe=$exe"
  local cmd
  cmd="DISCORD_TOKEN=$(printf '%q' "$DISCORD_TOKEN") FUCK_RUSSIA=true $(printf '%q' "$exe") $(sq "${DCE_ARGS[@]}")"
  maybe_pty "$cmd"
}

# ---------- list-channels short path ----------
run_list_channels() {
  local guild="$1"
  local effective_mode; effective_mode="$(resolve_mode)"
  log "listing channels for guild=$guild via mode=$effective_mode"
  case "$effective_mode" in
    docker)
      docker run --rm -e "DISCORD_TOKEN=${DISCORD_TOKEN}" -e "FUCK_RUSSIA=true" \
        "$DCE_DOCKER_IMAGE" channels --guild "$guild";;
    cli)
      local exe; exe="$(ensure_cli)"
      DISCORD_TOKEN="$DISCORD_TOKEN" FUCK_RUSSIA=true "$exe" channels --guild "$guild";;
    *) die "unknown mode: $effective_mode";;
  esac
}

# ---------- post-process: index.md ----------
# Lightweight summary so a downstream agent can grep without parsing JSON.
write_index() {
  local out_dir="$1"
  local json
  # DCE auto-names files when --output is a directory. Find the JSON.
  json="$(find "$out_dir" -maxdepth 1 -type f -name '*.json' | head -n1 || true)"
  local idx="$out_dir/index.md"
  {
    echo "# Discord export — channel $CHANNEL"
    echo
    echo "- generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "- format: $FORMAT"
    echo "- since: ${SINCE:-(none)}"
    echo "- before: ${BEFORE:-(none)}"
    echo "- include-threads: $INCLUDE_THREADS"
    echo "- media: $([[ $NO_MEDIA -eq 0 ]] && echo yes || echo no)"
    echo
    if [[ -n "$json" && -f "$json" ]]; then
      echo "## Files"
      echo
      echo "- export: \`$(basename "$json")\`"
      if [[ -d "$out_dir/attachments" ]]; then
        local n
        n="$(find "$out_dir/attachments" -type f | wc -l | tr -d ' ')"
        echo "- attachments: $n file(s) under \`attachments/\`"
      fi
      echo
      if command -v jq >/dev/null 2>&1; then
        echo "## Stats"
        echo
        jq -r '
          "- channel: \(.channel.name // "?") (guild: \(.guild.name // "?"))",
          "- messages: \(.messageCount // (.messages | length))",
          "- first: \(.messages[0].timestamp // "?")",
          "- last:  \(.messages[-1].timestamp // "?")"
        ' "$json" 2>/dev/null || echo "_(jq stats unavailable — JSON shape unexpected)_"
      else
        echo "_install jq for stats: \`apt-get install jq\`_"
      fi
    else
      echo "_no JSON export found in $out_dir — check DCE output above._"
    fi
  } > "$idx"
  log "wrote $idx"
}

# ---------- main ----------
if [[ -n "$LIST_CHANNELS_GUILD" ]]; then
  run_list_channels "$LIST_CHANNELS_GUILD"
  exit 0
fi

[[ -n "$CHANNEL" ]] || { usage; die "--channel is required for export"; }
[[ -n "$OUT_DIR" ]] || { usage; die "--out is required for export"; }

mkdir -p "$OUT_DIR"
EFFECTIVE_MODE="$(resolve_mode)"
log "channel=$CHANNEL out=$OUT_DIR mode=$EFFECTIVE_MODE format=$FORMAT"

case "$EFFECTIVE_MODE" in
  docker) run_docker "$OUT_DIR";;
  cli)    run_cli "$OUT_DIR";;
  *) die "unknown mode: $EFFECTIVE_MODE";;
esac

write_index "$OUT_DIR"
log "done."
