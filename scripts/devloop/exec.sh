#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"

require_cmds ssh
ensure_server_from_state_or_selector
write_ssh_config

if (($# == 0)); then
  exec ssh -F "$SSH_CONFIG_FILE" dev-box
fi

exec ssh -F "$SSH_CONFIG_FILE" dev-box "$*"
