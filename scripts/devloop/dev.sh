#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"

require_cmds jq ssh
requested_local_frontend_port="${LOCAL_FRONTEND_PORT:-}"
requested_local_backend_port="${LOCAL_BACKEND_PORT:-}"
ensure_server_from_state_or_selector
write_ssh_config

log "refreshing remote port allocation"
ports_json="$(ssh -F "$SSH_CONFIG_FILE" dev-box "cd '$REMOTE_REPO_DIR' && node scripts/setup-dev-environment.js get | tail -n 1")"
FRONTEND_PORT="$(jq -r '.frontend' <<<"$ports_json")"
BACKEND_PORT="$(jq -r '.backend' <<<"$ports_json")"
LOCAL_FRONTEND_PORT="${requested_local_frontend_port:-${LOCAL_FRONTEND_PORT:-$FRONTEND_PORT}}"
LOCAL_BACKEND_PORT="${requested_local_backend_port:-${LOCAL_BACKEND_PORT:-$BACKEND_PORT}}"

save_state

log "restarting remote pnpm dev server"
stop_remote_dev_process
ssh -F "$SSH_CONFIG_FILE" dev-box \
  REMOTE_REPO_DIR="$REMOTE_REPO_DIR" \
  REMOTE_DEV_LOG="$REMOTE_DEV_LOG" \
  REMOTE_DEV_PID="$REMOTE_DEV_PID" \
  FRONTEND_PORT="$FRONTEND_PORT" \
  BACKEND_PORT="$BACKEND_PORT" \
  'bash -s' <<'EOF'
set -euo pipefail
export PATH="/root/.cargo/bin:$PATH"
export RUSTC_WRAPPER="/root/.cargo/bin/sccache"
cd "$REMOTE_REPO_DIR"
nohup env \
  VIBE_KANBAN_TRACE=1 \
  FRONTEND_PORT="$FRONTEND_PORT" \
  BACKEND_PORT="$BACKEND_PORT" \
  pnpm run dev >"$REMOTE_DEV_LOG" 2>&1 &
echo $! >"$REMOTE_DEV_PID"
EOF

log "waiting for remote frontend/backend ports to listen"
ssh -F "$SSH_CONFIG_FILE" dev-box \
  FRONTEND_PORT="$FRONTEND_PORT" \
  BACKEND_PORT="$BACKEND_PORT" \
  'bash -s' <<'EOF'
set -euo pipefail
for _ in $(seq 1 60); do
  frontend_ready=0
  backend_ready=0
  ss -ltnH | awk '{print $4}' | grep -Eq "(^|:)$FRONTEND_PORT$" && frontend_ready=1
  ss -ltnH | awk '{print $4}' | grep -Eq "(^|:)$BACKEND_PORT$" && backend_ready=1
  if [[ "$frontend_ready" == "1" && "$backend_ready" == "1" ]]; then
    exit 0
  fi
  sleep 2
done
exit 1
EOF

log "opening SSH tunnel on localhost:$LOCAL_FRONTEND_PORT and localhost:$LOCAL_BACKEND_PORT"
stop_local_tunnel
nohup ssh \
  -F "$SSH_CONFIG_FILE" \
  -N \
  -o ExitOnForwardFailure=yes \
  -L "$LOCAL_FRONTEND_PORT:127.0.0.1:$FRONTEND_PORT" \
  -L "$LOCAL_BACKEND_PORT:127.0.0.1:$BACKEND_PORT" \
  dev-box >"$LOCAL_TUNNEL_LOG" 2>&1 &
echo $! >"$LOCAL_TUNNEL_PID_FILE"

sleep 1
if ! kill -0 "$(cat "$LOCAL_TUNNEL_PID_FILE")" >/dev/null 2>&1; then
  cat "$LOCAL_TUNNEL_LOG" >&2 || true
  die "SSH tunnel exited before becoming ready"
fi

wait_for_local_port "$LOCAL_FRONTEND_PORT" || die "frontend tunnel did not come up on localhost:$LOCAL_FRONTEND_PORT"
wait_for_local_port "$LOCAL_BACKEND_PORT" || die "backend tunnel did not come up on localhost:$LOCAL_BACKEND_PORT"

save_state

cat <<EOF
Remote dev server is running.
frontend:    http://localhost:$LOCAL_FRONTEND_PORT
backend:     http://localhost:$LOCAL_BACKEND_PORT
ssh:         ssh -F $SSH_CONFIG_FILE dev-box
logs:        bash scripts/devloop/exec.sh 'tail -f $REMOTE_DEV_LOG'
tunnel_pid:  $(cat "$LOCAL_TUNNEL_PID_FILE")
EOF
