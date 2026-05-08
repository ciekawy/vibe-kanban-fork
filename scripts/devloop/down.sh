#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"

require_cmds hcloud jq ssh

hard_wipe=0
if [[ "${1:-}" == "--wipe" ]]; then
  hard_wipe=1
fi

if ((hard_wipe)); then
  log "stopping local SSH tunnel"
  stop_local_tunnel

  if [[ -f "$STATE_FILE" ]]; then
    load_state
    if [[ -n "${SERVER_IPV4:-}" ]]; then
      write_ssh_config
      log "stopping remote dev services on the recorded active instance"
      stop_remote_dev_process || true
    fi
  fi

  log "running hard wipe for any remaining type=devloop instances"
  while IFS=$'\t' read -r id name; do
    [[ -n "$id" ]] || continue
    log "hard-deleting stray server $name ($id)"
    hcloud_run server delete "$id" >/dev/null || true
  done < <(active_servers_json | jq -r '.[] | [.id, .name] | @tsv')

  clear_state
  log "devloop teardown complete"
  exit 0
fi

if [[ -f "$STATE_FILE" ]]; then
  ensure_server_from_state_or_selector
  write_ssh_config
  log "stopping remote dev services"
  stop_remote_dev_process || true
else
  assert_single_devloop_server
fi

log "stopping local SSH tunnel"
stop_local_tunnel

if [[ "${SERVER_ID:-}" == "" ]]; then
  servers_json="$(active_servers_json)"
  if [[ "$(jq 'length' <<<"$servers_json")" == "1" ]]; then
    set_server_from_json "$(jq '.[0]' <<<"$servers_json")"
  fi
fi

if [[ "${SERVER_ID:-}" != "" ]]; then
  log "deleting Hetzner server $SERVER_NAME ($SERVER_ID)"
  hcloud_run server delete "$SERVER_ID" >/dev/null || true
fi

clear_state
log "devloop teardown complete"
