# Runbook — Self-hosted Test CI on Hetzner Cloud

**Status:** active since VIB-80 (2026-05-05)
**Workflows:** `.github/workflows/test.yml`, `.github/workflows/runner-watchdog.yml`
**Action:** [`Cyclenerd/hcloud-github-runner`](https://github.com/Cyclenerd/hcloud-github-runner) v1.4.0, pinned by SHA `54da4707b01dfca5dd38cd15cde4afcd950f2b4a`.

## Architecture

```
┌──────────────────────┐
│  create-runner       │  runs-on: ubuntu-latest
│  (Cyclenerd, mode=   │  ~30 s — POSTs to Hetzner API,
│   create)            │  waits for runner registration
└──────────┬───────────┘  outputs: label, server_id
           │
           │ runs-on: ${{ needs.create-runner.outputs.label }}
           ▼
┌──────────────────────┐
│ 7 jobs (changes,     │  All share ONE Hetzner VM. The runner is
│ frontend-checks, …,  │  not registered with --ephemeral, so it
│ tauri-checks)        │  serves jobs sequentially until the VM is
└──────────┬───────────┘  destroyed. (Single VM ⇒ single hour billed.)
           │
           ▼
┌──────────────────────┐
│  delete-runner       │  runs-on: ubuntu-latest, if: always()
│  (Cyclenerd, mode=   │  Destroys the Hetzner VM and deregisters
│   delete)            │  the runner. Runs on success/failure/cancel.
└──────────────────────┘
```

`runner-watchdog.yml` runs daily at **03:17 UTC** as a safety net: lists Hetzner
servers labelled `type=github-runner,gh-repo-id=<this repo>` older than 2 h and
destroys them. Fails (red) if it deletes anything — that signals the primary
cleanup path didn't fire.

### Why one VM, sequential jobs?

Cyclenerd registers a single non-ephemeral runner per `create-runner` call.
GitHub schedules `runs-on: <label>` jobs onto the matching runner one at a
time, so the seven Test jobs execute serially on the same machine. We accept
the loss of in-job parallelism in exchange for: (a) one Hetzner hour billed
regardless of how many jobs run; (b) shared on-disk caches between jobs in a
single run; (c) a much simpler tear-down model than per-job VMs.

If we ever need parallelism, the upgrade path is one of:
  - `pre_runner_script` to register multiple labels and accept concurrent jobs
    (not supported by stock GitHub runner — would require a fleet),
  - one `create-runner` per heavy job + a shared cleanup (ugly), or
  - migrating to an Actions Runner Controller in a small Hetzner k3s cluster.

## Secrets

| Name           | Scope               | Provenance                           | Rotation |
|----------------|---------------------|--------------------------------------|----------|
| `HCLOUD_TOKEN` | Repo secret         | Hetzner Cloud project API token, **Read & Write** | On Hetzner project rotation; no fixed cadence (Hetzner tokens don't expire). |
| `RUNNER_PAT`   | Repo secret         | GitHub fine-grained PAT scoped to **only** `ciekawy/vibe-kanban`, with `Administration: Read & Write` and `Actions: Read`. | **90 days**. Calendar reminder mandatory. |

### Setting / rotating secrets

```sh
# HCLOUD_TOKEN — load from a non-printing source, never echo.
( set +x; . ~/.env.holicode-cloud && \
    gh secret set HCLOUD_TOKEN --repo ciekawy/vibe-kanban --body "$HETZNER_API_KEY" )

# RUNNER_PAT — created manually at
#   https://github.com/settings/personal-access-tokens/new
# Repository access:  Only ciekawy/vibe-kanban
# Repository perms:   Administration → Read and write
#                     Actions        → Read-only
# Expiry:             90 days
# Then:
gh secret set RUNNER_PAT --repo ciekawy/vibe-kanban < /tmp/runner-pat.txt
shred -u /tmp/runner-pat.txt
```

## Cost expectation

- **Server type:** `ccx23` — 4 vCPU dedicated AMD / 16 GB RAM / 80 GB NVMe / **€0.034/h**.
- **Location:** `nbg1` (cheapest EU).
- **Image:** `ubuntu-24.04` (stock; no pre-baked snapshot yet — separate follow-up).
- Hetzner **rounds up to the full hour** on each VM. One PR that runs Test once = ~€0.034 regardless of whether it took 8 min or 55 min.
- Re-runs and pushes each spin a fresh VM ⇒ a fresh hour billed.
- Typical month at current PR cadence: **< €5**.

If after a few real runs `ccx23` is consistently CPU-bound, bump to **`cpx41`**
(8 vCPU shared AMD / 16 GB / 240 GB NVMe / ~€0.042/h) by editing
`server_type:` in `test.yml` `create-runner` job. If 16 GB is tight, **`ccx33`**
(8 vCPU dedicated / 32 GB / ~€0.069/h) is the next step up.

## Failure modes & recovery

| Symptom | What happened | Recovery |
|---|---|---|
| `create-runner` red | Hetzner outage, image unavailable, project quota hit, or `HCLOUD_TOKEN`/`RUNNER_PAT` invalid. | Main jobs skip on `runs-on: <missing label>`. `delete-runner` is gated on `needs.create-runner.result == 'success'` so it does NOT run (nothing to delete). Re-run after fixing the token / waiting on Hetzner. |
| Main jobs queued indefinitely | Runner registered but VM didn't come up. | Wait for `create-runner` step `runner_wait` (default 10 min) to fail it. Cancel the workflow → `delete-runner` fires → VM cleaned up. |
| `delete-runner` red | Token revoked, Hetzner API blip. | Watchdog mops up within 24 h. Inspect `delete-runner` logs and rerun manually via `workflow_dispatch` if needed. |
| Watchdog red | Found and deleted orphan(s) → primary cleanup didn't fire. | Investigate the run referenced in the deleted server's name (`gh-runner-<random>`). Check whether ubuntu-latest pool was disrupted around that time. |
| `RUNNER_PAT` expired | `create-runner` fails with HTTP 401 from GitHub when minting the registration token. | Calendar reminder should fire 7 days early. Rotate per "Setting / rotating secrets" above. |
| Hetzner project budget exhausted | `hcloud server create` fails. Same recovery as Hetzner outage. Top up the project. |

## Bumping the server type

1. Edit `.github/workflows/test.yml` → `create-runner` job → `with.server_type:`.
2. Open PR; the Test workflow on that PR is the validation.
3. Verify wall-clock time and any OOMs in `frontend-checks` / `backend-test`.
4. Update the **Cost expectation** section above with the new hourly rate.

## Operational links

- Hetzner Cloud Console (servers list): https://console.hetzner.cloud/
- GitHub repo secrets: https://github.com/ciekawy/vibe-kanban/settings/secrets/actions
- Watchdog runs: https://github.com/ciekawy/vibe-kanban/actions/workflows/runner-watchdog.yml
- Cyclenerd action source: https://github.com/Cyclenerd/hcloud-github-runner

## Related

- VIB-79 — research and decision (closed when this lands).
- VIB-80 — implementation issue (this runbook).
- PR #22 — superseded `ubuntu-latest` approach.
