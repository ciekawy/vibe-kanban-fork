#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"

require_cmds git hcloud jq rsync ssh
assert_single_devloop_server

load_state

if [[ -z "${SERVER_ID:-}" ]] || ! server_json_by_id "$SERVER_ID" >/dev/null 2>&1; then
  servers_json="$(active_servers_json)"
  if [[ "$(jq 'length' <<<"$servers_json")" == "1" ]]; then
    set_server_from_json "$(jq '.[0]' <<<"$servers_json")"
    log "reusing existing Hetzner server $SERVER_NAME ($SERVER_ID)"
  else
    image="$(resolve_snapshot_image)"
    branch_slug="$(git -C "$REPO_ROOT" branch --show-current | tr '/_' '-' | tr -cd '[:alnum:]-' | cut -c1-20)"
    user_slug="$(whoami | tr -cd '[:alnum:]-' | cut -c1-12)"
    SERVER_NAME="vk-devloop-${user_slug}-${branch_slug:-main}"

    cloud_init_file="$(mktemp)"
    trap 'rm -f "$cloud_init_file"' EXIT
    render_cloud_init >"$cloud_init_file"

    log "creating Hetzner server $SERVER_NAME from image $image"
    create_json="$(
      hcloud_json server create \
        --name "$SERVER_NAME" \
        --type "$DEFAULT_SERVER_TYPE" \
        --location "$DEFAULT_LOCATION" \
        --image "$image" \
        --ssh-key "${HCLOUD_SSH_KEY_ID:?HCLOUD_SSH_KEY_ID must be set}" \
        --label "type=devloop,repo=vibe-kanban" \
        --user-data-from-file "$cloud_init_file"
    )"

    set_server_from_json "$(jq '.server' <<<"$create_json")"
  fi
else
  set_server_from_json "$(server_json_by_id "$SERVER_ID")"
  log "refreshing existing Hetzner server $SERVER_NAME ($SERVER_ID)"
fi

save_state
write_ssh_config

if [[ "$SERVER_STATUS" != "running" ]]; then
  log "powering on $SERVER_NAME"
  if ! hcloud_run server poweron "$SERVER_ID" >/dev/null; then
    warn "poweron returned non-zero for $SERVER_NAME ($SERVER_ID); SSH may time out"
  fi
fi

server_json="$(server_json_by_id "$SERVER_ID")"
set_server_from_json "$server_json"
save_state
write_ssh_config

wait_for_ssh "$SERVER_IPV4"
wait_for_cloud_init
bootstrap_remote_host
sync_repo_to_remote
install_repo_dependencies

cat <<EOF
Hetzner dev box is ready.
name:        $SERVER_NAME
server_id:   $SERVER_ID
ssh:         ssh -F $SSH_CONFIG_FILE dev-box
exec:        bash scripts/devloop/exec.sh '<cmd>'
repo:        $REMOTE_REPO_DIR
EOF
