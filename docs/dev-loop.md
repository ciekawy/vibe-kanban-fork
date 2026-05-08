---
title: Hetzner Dev Loop
description: Provision, run, tunnel, and tear down a self-managed Hetzner development box for vibe-kanban without going through GitHub Actions or the npm registry.
---

# Hetzner dev loop

This dev loop provisions a single Hetzner Cloud box for your current `vibe-kanban`
branch, syncs your local working tree to it, runs `pnpm run dev` remotely, and exposes
the remote frontend and backend back to your machine through SSH tunnels.

> **Do not use this for production.**
> The scripts assume a single-developer scratch box, run the app in development mode,
> and rely on an SSH tunnel for access control.

## What Phase 1 does

- Creates or reuses one Hetzner Cloud server labelled `type=devloop`
- Bootstraps Rust nightly, Node 22, pnpm, and `sccache`
- `rsync`s your current local working tree to the remote box
- Runs `pnpm install --frozen-lockfile`
- Starts `pnpm run dev` remotely with `VIBE_KANBAN_TRACE=1`
- Forwards the remote frontend and backend ports to `localhost`
- Tears the instance down again with `scripts/devloop/down.sh`

Phase 1 does **not** include Playwright wiring, event-trace capture, CI integration, or
shared multi-developer instances.

## Prerequisites

You need these tools locally:

- `hcloud`
- `jq`
- `rsync`
- `ssh`
- `git`
- `op` from 1Password, unless you export `HCLOUD_TOKEN` yourself

You also need the Hetzner SSH key id that the repo already uses for runner provisioning:

```bash
export HCLOUD_SSH_KEY_ID='<hetzner-ssh-key-id>'
```

The scripts read the Hetzner API token from 1Password on demand:

```bash
op read 'op://Personal/Hetzner Cloud API/credential'
```

If you already have a shell that exports `HCLOUD_TOKEN`, the scripts use that value
instead.

## Provision and sync

Run:

```bash
bash scripts/devloop/up.sh
```

What happens:

1. The script refuses to continue if more than one `type=devloop` server exists in the
   Hetzner project.
2. If one `type=devloop` server already exists, the script reuses it.
3. Otherwise it creates a new `cpx41` server in `nbg1`.
4. It prefers a snapshot if you set either `DEVLOOP_SNAPSHOT_SELECTOR` or
   `DEVLOOP_SNAPSHOT_NAME`. If you do not set either, it falls back to `ubuntu-24.04`
   with cloud-init.
5. It waits for SSH, bootstraps the toolchain, `rsync`s the working tree, and runs
   `pnpm install --frozen-lockfile`.

Useful overrides:

```bash
DEVLOOP_SERVER_TYPE=ccx33 bash scripts/devloop/up.sh
DEVLOOP_LOCATION=fsn1 bash scripts/devloop/up.sh
DEVLOOP_SNAPSHOT_SELECTOR='role=devloop-base' bash scripts/devloop/up.sh
DEVLOOP_SNAPSHOT_NAME='vk-devloop-golden' bash scripts/devloop/up.sh
```

The script writes its local state into `.git/devloop/`, including an SSH config snippet
for the active box.

## Start the remote dev server

Run:

```bash
bash scripts/devloop/dev.sh
```

This script:

1. Reuses the active dev box from `.git/devloop/state.env`
2. Allocates or reuses the repo's normal frontend and backend dev ports on the remote box
3. Restarts `pnpm run dev` with `VIBE_KANBAN_TRACE=1`
4. Opens local SSH forwards for the frontend and backend ports

After that you can open the frontend locally at:

```text
http://localhost:<frontend-port>
```

If you need different local port numbers for the tunnel:

```bash
LOCAL_FRONTEND_PORT=3300 LOCAL_BACKEND_PORT=3301 bash scripts/devloop/dev.sh
```

To inspect the remote log stream:

```bash
bash scripts/devloop/exec.sh 'tail -f /root/vibe-kanban-devloop/logs/dev.log'
```

To open a shell on the dev box:

```bash
bash scripts/devloop/exec.sh
```

## Tear down

Run:

```bash
bash scripts/devloop/down.sh
```

The default is intentionally conservative on cost: it stops the dev process, closes the
local tunnel, and deletes the Hetzner server.

If the local state is stale and you want to delete **any** remaining `type=devloop`
server in the project, run:

```bash
bash scripts/devloop/down.sh --wipe
```

`--wipe` is the hard-delete path. Use it when provisioning failed mid-run or when you
want to guarantee that no old `type=devloop` server survives.

## Costs and lifecycle

Phase 1 defaults to `cpx41` because it is the lowest-friction baseline for backend + web
dev on this repo. Adjust it with `DEVLOOP_SERVER_TYPE` if you need a larger box.

Cost expectations:

- You pay for the server while it exists
- You do not pay extra for reuse logic itself; re-running `up.sh` refreshes the same box
- A snapshot-backed warm start is faster than a scratch build and reduces repeated setup
  cost
- `down.sh` deletes the instance by default, which avoids idle billing drift

Recommended workflow:

1. Run `up.sh` once at the start of a coding session.
2. Re-run `up.sh` after local changes when you want to refresh the remote working tree.
3. Run `dev.sh` when you want the tunnel and remote dev server.
4. Run `down.sh` when you are done.

## Troubleshooting

### More than one `type=devloop` instance exists

The scripts stop immediately. Clean up stray boxes first:

```bash
hcloud server list -l type=devloop
bash scripts/devloop/down.sh --wipe
```

### `HCLOUD_SSH_KEY_ID` is missing

Export the Hetzner SSH key id before running `up.sh`. The scripts do not infer it.

### `op` is unavailable

Either install the 1Password CLI or export `HCLOUD_TOKEN` manually for the shell that
runs the scripts.

### `dev.sh` cannot open the local tunnel

Another process is probably already using the requested local port. Re-run `dev.sh` with
`LOCAL_FRONTEND_PORT` and `LOCAL_BACKEND_PORT` set to free ports.
