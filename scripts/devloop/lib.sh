#!/usr/bin/env bash

set -euo pipefail

DEVLOOP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$DEVLOOP_DIR/../.." && pwd)"
GIT_DIR="$(git -C "$REPO_ROOT" rev-parse --absolute-git-dir)"
STATE_DIR="$GIT_DIR/devloop"
STATE_FILE="$STATE_DIR/state.env"
SSH_CONFIG_FILE="$STATE_DIR/ssh_config"
SERVER_LABEL_SELECTOR="type=devloop"
DEFAULT_SERVER_TYPE="${DEVLOOP_SERVER_TYPE:-cpx41}"
DEFAULT_LOCATION="${DEVLOOP_LOCATION:-nbg1}"
DEFAULT_IMAGE="${DEVLOOP_IMAGE:-ubuntu-24.04}"
REMOTE_BASE_DIR="${DEVLOOP_REMOTE_BASE_DIR:-/root/vibe-kanban-devloop}"
REMOTE_REPO_DIR="$REMOTE_BASE_DIR/repo"
REMOTE_LOG_DIR="$REMOTE_BASE_DIR/logs"
REMOTE_DEV_LOG="$REMOTE_LOG_DIR/dev.log"
REMOTE_DEV_PID="$REMOTE_BASE_DIR/dev.pid"
LOCAL_TUNNEL_PID_FILE="$STATE_DIR/tunnel.pid"
LOCAL_TUNNEL_LOG="$STATE_DIR/tunnel.log"
PNPM_VERSION="$(jq -r '.packageManager | split("@")[1]' "$REPO_ROOT/package.json")"
RUST_TOOLCHAIN="$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$REPO_ROOT/rust-toolchain.toml")"
NODE_MAJOR_VERSION="${NODE_MAJOR_VERSION:-22}"

mkdir -p "$STATE_DIR"

log() {
  printf '[devloop] %s\n' "$*"
}

warn() {
  printf '[devloop] warning: %s\n' "$*" >&2
}

die() {
  printf '[devloop] error: %s\n' "$*" >&2
  exit 1
}

require_cmds() {
  local missing=()
  local cmd
  for cmd in "$@"; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      missing+=("$cmd")
    fi
  done

  if ((${#missing[@]} > 0)); then
    die "missing required commands: ${missing[*]}"
  fi
}

resolve_hcloud_token() {
  # The Hetzner token lives in 1Password:
  #   op://Personal/Hetzner Cloud API/credential
  # The scripts never inline it; they read it on demand unless HCLOUD_TOKEN
  # is already exported in the caller's shell.
  if [[ -n "${HCLOUD_TOKEN:-}" ]]; then
    printf '%s\n' "$HCLOUD_TOKEN"
    return 0
  fi

  if ! command -v op >/dev/null 2>&1; then
    die "HCLOUD_TOKEN is not set and 1Password CLI (op) is unavailable"
  fi

  op read 'op://Personal/Hetzner Cloud API/credential'
}

hcloud_json() {
  local token
  token="$(resolve_hcloud_token)"
  HCLOUD_TOKEN="$token" hcloud "$@" -o json
}

hcloud_run() {
  local token
  token="$(resolve_hcloud_token)"
  HCLOUD_TOKEN="$token" hcloud "$@"
}

active_servers_json() {
  hcloud_json server list -l "$SERVER_LABEL_SELECTOR"
}

assert_single_devloop_server() {
  local servers_json count
  servers_json="$(active_servers_json)"
  count="$(jq 'length' <<<"$servers_json")"

  if ((count > 1)); then
    jq -r '.[] | "  id=\(.id) name=\(.name) status=\(.status)"' <<<"$servers_json" >&2
    die "found more than one Hetzner server with label selector '$SERVER_LABEL_SELECTOR'"
  fi
}

load_state() {
  if [[ -f "$STATE_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$STATE_FILE"
  fi
}

save_state() {
  cat >"$STATE_FILE" <<EOF
SERVER_ID=$SERVER_ID
SERVER_NAME=$SERVER_NAME
SERVER_IPV4=$SERVER_IPV4
SERVER_STATUS=$SERVER_STATUS
REMOTE_REPO_DIR=$REMOTE_REPO_DIR
FRONTEND_PORT=${FRONTEND_PORT:-}
BACKEND_PORT=${BACKEND_PORT:-}
LOCAL_FRONTEND_PORT=${LOCAL_FRONTEND_PORT:-}
LOCAL_BACKEND_PORT=${LOCAL_BACKEND_PORT:-}
EOF
}

clear_state() {
  rm -f "$STATE_FILE" "$SSH_CONFIG_FILE" "$LOCAL_TUNNEL_PID_FILE" "$LOCAL_TUNNEL_LOG"
}

server_json_by_id() {
  hcloud_json server describe "$1"
}

set_server_from_json() {
  local server_json="$1"
  SERVER_ID="$(jq -r '.id' <<<"$server_json")"
  SERVER_NAME="$(jq -r '.name' <<<"$server_json")"
  SERVER_STATUS="$(jq -r '.status' <<<"$server_json")"
  SERVER_IPV4="$(jq -r '.public_net.ipv4.ip' <<<"$server_json")"
}

ensure_server_from_state_or_selector() {
  load_state
  if [[ -n "${SERVER_ID:-}" ]]; then
    if server_json_by_id "$SERVER_ID" >/dev/null 2>&1; then
      set_server_from_json "$(server_json_by_id "$SERVER_ID")"
      return 0
    fi
  fi

  assert_single_devloop_server
  local servers_json count
  servers_json="$(active_servers_json)"
  count="$(jq 'length' <<<"$servers_json")"
  if ((count == 0)); then
    die "no active devloop instance found; run scripts/devloop/up.sh first"
  fi
  set_server_from_json "$(jq '.[0]' <<<"$servers_json")"
  save_state
}

resolve_snapshot_image() {
  local selector="${DEVLOOP_SNAPSHOT_SELECTOR:-}"
  local name="${DEVLOOP_SNAPSHOT_NAME:-}"

  if [[ -n "$selector" ]]; then
    local images_json image_id
    images_json="$(hcloud_json image list -t snapshot -l "$selector")"
    image_id="$(jq -r 'if length == 0 then "" else .[0].id end' <<<"$images_json")"
    if [[ -n "$image_id" ]]; then
      printf '%s\n' "$image_id"
      return 0
    fi
  fi

  if [[ -n "$name" ]]; then
    printf '%s\n' "$name"
    return 0
  fi

  printf '%s\n' "$DEFAULT_IMAGE"
}

render_cloud_init() {
  cat <<'EOF'
#cloud-config
package_update: true
package_upgrade: false
packages:
  - build-essential
  - pkg-config
  - libssl-dev
  - libsqlite3-dev
  - libpq-dev
  - libclang-dev
  - clang
  - cmake
  - zlib1g-dev
  - libffi-dev
  - perl
  - xz-utils
  - unzip
  - curl
  - ca-certificates
  - git
  - gnupg
  - jq
  - rsync
  - mold
write_files:
  - path: /root/.cargo/config.toml
    permissions: '0644'
    content: |
      [target.aarch64-unknown-linux-gnu]
      linker = "clang"
      rustflags = ["-C", "link-arg=-fuse-ld=/usr/bin/mold"]

      [target.x86_64-unknown-linux-gnu]
      linker = "clang"
      rustflags = ["-C", "link-arg=-fuse-ld=/usr/bin/mold"]
runcmd:
  - mkdir -p /root/vibe-kanban-devloop/logs
EOF
}

wait_for_ssh() {
  local ip="$1"
  local retries="${2:-60}"
  local i
  for ((i = 1; i <= retries; i++)); do
    if ssh \
      -o BatchMode=yes \
      -o ConnectTimeout=5 \
      -o StrictHostKeyChecking=accept-new \
      "root@$ip" true >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done

  die "timed out waiting for SSH on $ip"
}

wait_for_cloud_init() {
  log "waiting for cloud-init to finish on $SERVER_NAME"
  ssh -F "$SSH_CONFIG_FILE" dev-box 'bash -s' <<'EOF'
set -euo pipefail
if command -v cloud-init >/dev/null 2>&1; then
  cloud-init status --wait >/dev/null
fi
EOF
}

wait_for_local_port() {
  local port="$1"
  local retries="${2:-30}"
  local i
  for ((i = 1; i <= retries; i++)); do
    if bash -lc "exec 3<>/dev/tcp/127.0.0.1/$port" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done

  return 1
}

write_ssh_config() {
  cat >"$SSH_CONFIG_FILE" <<EOF
Host dev-box
  HostName $SERVER_IPV4
  User root
  ServerAliveInterval 30
  ServerAliveCountMax 3
  StrictHostKeyChecking accept-new
  UserKnownHostsFile ~/.ssh/known_hosts
EOF
}

ssh_devbox() {
  ssh -F "$SSH_CONFIG_FILE" dev-box "$@"
}

run_remote_script() {
  local script="$1"
  ssh -F "$SSH_CONFIG_FILE" dev-box "bash -s" <<EOF
$script
EOF
}

bootstrap_remote_host() {
  log "bootstrapping remote toolchain on $SERVER_NAME ($SERVER_IPV4)"
  ssh -F "$SSH_CONFIG_FILE" dev-box \
    RUST_TOOLCHAIN="$RUST_TOOLCHAIN" \
    PNPM_VERSION="$PNPM_VERSION" \
    NODE_MAJOR_VERSION="$NODE_MAJOR_VERSION" \
    REMOTE_BASE_DIR="$REMOTE_BASE_DIR" \
    'bash -s' <<'EOF'
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
mkdir -p "$REMOTE_BASE_DIR/logs" /root/.cargo/bin

if ! command -v rustup >/dev/null 2>&1; then
  curl https://sh.rustup.rs -sSf | sh -s -- -y --profile default
fi

export PATH="/root/.cargo/bin:$PATH"

if ! rustup toolchain list | grep -Fq "$RUST_TOOLCHAIN"; then
  rustup toolchain install "$RUST_TOOLCHAIN"
fi
rustup default "$RUST_TOOLCHAIN"
rustup component add rustfmt rust-analyzer rust-src rust-std --toolchain "$RUST_TOOLCHAIN"

needs_node_install=0
if ! command -v node >/dev/null 2>&1; then
  needs_node_install=1
elif [[ "$(node -p 'process.versions.node.split(\".\")[0]')" != "$NODE_MAJOR_VERSION" ]]; then
  needs_node_install=1
fi

if [[ "$needs_node_install" == "1" ]]; then
  install -d /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR_VERSION}.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update
  apt-get install -y nodejs
fi

corepack enable
corepack prepare "pnpm@${PNPM_VERSION}" --activate

if ! command -v sccache >/dev/null 2>&1; then
  cargo install sccache --locked
fi

grep -q 'RUSTC_WRAPPER' /root/.profile 2>/dev/null || cat >>/root/.profile <<'PROFILE'
export PATH="/root/.cargo/bin:$PATH"
export RUSTC_WRAPPER="/root/.cargo/bin/sccache"
PROFILE
EOF
}

sync_repo_to_remote() {
  log "syncing working tree to $SERVER_NAME"
  rsync -az --delete \
    --exclude '.git' \
    --exclude 'node_modules' \
    --exclude 'target' \
    --exclude '.turbo' \
    --exclude '.DS_Store' \
    --exclude '.idea' \
    --exclude '.vscode' \
    --exclude 'dist' \
    --exclude 'dev_assets' \
    -e "ssh -F $SSH_CONFIG_FILE" \
    "$REPO_ROOT/" "dev-box:$REMOTE_REPO_DIR/"
}

install_repo_dependencies() {
  log "installing pnpm dependencies on $SERVER_NAME"
  ssh -F "$SSH_CONFIG_FILE" dev-box \
    REMOTE_REPO_DIR="$REMOTE_REPO_DIR" \
    'bash -s' <<'EOF'
set -euo pipefail
export PATH="/root/.cargo/bin:$PATH"
export RUSTC_WRAPPER="/root/.cargo/bin/sccache"
cd "$REMOTE_REPO_DIR"
pnpm install --frozen-lockfile
EOF
}

stop_remote_dev_process() {
  ssh -F "$SSH_CONFIG_FILE" dev-box \
    REMOTE_DEV_PID="$REMOTE_DEV_PID" \
    'bash -s' <<'EOF'
set -euo pipefail

if [[ -f "$REMOTE_DEV_PID" ]]; then
  pid="$(cat "$REMOTE_DEV_PID")"
  if kill -0 "$pid" >/dev/null 2>&1; then
    kill "$pid"
    for _ in $(seq 1 20); do
      if ! kill -0 "$pid" >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
    if kill -0 "$pid" >/dev/null 2>&1; then
      kill -9 "$pid"
    fi
  fi
  rm -f "$REMOTE_DEV_PID"
fi

pkill -f 'pnpm run dev' >/dev/null 2>&1 || true
EOF
}

stop_local_tunnel() {
  if [[ -f "$LOCAL_TUNNEL_PID_FILE" ]]; then
    local pid
    pid="$(cat "$LOCAL_TUNNEL_PID_FILE")"
    if kill -0 "$pid" >/dev/null 2>&1; then
      kill "$pid" >/dev/null 2>&1 || true
      wait "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$LOCAL_TUNNEL_PID_FILE"
}
