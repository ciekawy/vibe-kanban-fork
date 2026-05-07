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

> Prices below are the Germany / Finland (incl. `nbg1`) hourly rates from
> Hetzner's [price-adjustment notice effective 2026-04-01][hcloud-pricing],
> **excluding VAT**. Treat them as point-in-time — verify against the linked
> page before quoting numbers in budget conversations.

[hcloud-pricing]: https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/

- **Server type:** `ccx33` — 8 vCPU dedicated AMD / 32 GB RAM / 240 GB NVMe / **€0.1001/h** (Germany/Finland excl. VAT, per Hetzner 2026-04-01 price-adjustment notice).
- **Location:** `nbg1` (Germany).
- **Image:** `ubuntu-24.04` (stock; no pre-baked snapshot yet — separate follow-up).
- Hetzner **rounds up to the full hour** on each VM. Per-run cost: ~€0.1001 regardless of whether it took 8 min or 55 min.
- Re-runs and pushes each spin a fresh VM ⇒ a fresh hour billed.
- Typical month (~100 runs): **~€10** excl. VAT.
- Bumped from `ccx23` (VIB-83) after measuring cargo-bound jobs at ~5 min on 4 vCPU; `ccx33`'s 8 vCPU dedicated reduces wall-clock 30-40% with 2× hourly rate.

If after a few real runs `ccx33` is still consistently CPU-bound or RAM-tight,
bump to **`ccx43`** (16 vCPU dedicated AMD / 64 GB RAM) by editing
`server_type:` in `test.yml` `create-runner` job and then re-measuring CI wall-clock.

## Failure modes & recovery

| Symptom | What happened | Recovery |
|---|---|---|
| `create-runner` red | Hetzner outage, image unavailable, project quota hit, or `HCLOUD_TOKEN`/`RUNNER_PAT` invalid. | Each main job's `if:` requires `needs.create-runner.result == 'success'`, so all 7 main jobs cleanly **skip** (no fanned-out failures from an empty `runs-on` label). `delete-runner` is also gated on the same condition, so it does NOT run when there is nothing to destroy. Re-run after fixing the token / waiting on Hetzner. |
| Main jobs queued indefinitely | Runner registered but VM didn't come up. | Wait for `create-runner` step `runner_wait` (default 10 min) to fail it. Cancel the workflow → `delete-runner` fires → VM cleaned up. |
| `delete-runner` red | Token revoked, Hetzner API blip. | Watchdog mops up within 24 h. Inspect `delete-runner` logs and rerun manually via `workflow_dispatch` if needed. |
| Watchdog red | Found and deleted orphan(s) → primary cleanup didn't fire. | Investigate the run referenced in the deleted server's name. Names follow `gh-runner-<repo_id>-<run_id>-<run_attempt>`, so the GitHub run is recoverable from the name alone. Check whether the ubuntu-latest pool was disrupted around that time. |
| `RUNNER_PAT` expired | `create-runner` fails with HTTP 401 from GitHub when minting the registration token. | Calendar reminder should fire 7 days early. Rotate per "Setting / rotating secrets" above. |
| Hetzner project budget exhausted | `hcloud server create` fails. Same recovery as Hetzner outage. Top up the project. |

## SSH-debugging a runner mid-flight

The `create-runner` job injects the Hetzner SSH key whose ID is stored
in `vars.HCLOUD_SSH_KEY_ID` (a repo variable, not a secret — it is just
an integer ID). The matching public key lives in the Hetzner project's
"SSH keys" tab.

A normal Test run still tears the VM down at the end. To keep it alive
for inspection:

```sh
gh workflow run test.yml --repo ciekawy/vibe-kanban \
    --ref <branch> -f keep_runner=true
```

Then in the run's `create-runner` job summary you'll see:

```
### Hetzner runner SSH info
- name:       gh-runner-<repo_id>-<run_id>-<run_attempt>
- server_id:  12345678
- ssh:        ssh root@A.B.C.D
> ⚠️ keep_runner=true — VM will persist after jobs finish.
```

A GitHub `::notice` annotation surfaces the same info on the run page.

When done:

```sh
hcloud server delete <server_id>
```

The watchdog reaps anything older than 2 h regardless, so a forgotten
runner costs at most one extra Hetzner-billed hour.

### Adding maintainers' keys

Upload the pubkey via Hetzner Cloud Console (Security → SSH Keys), or
via API:

```sh
( set +x; OP_SERVICE_ACCOUNT_TOKEN="$(cat ~/.config/op/service_account_token)"
  op item get 'hetzner vibe-kanban-ci' --vault 'Automation / CLI' \
    --fields label=hcloud_token --reveal --format json | jq -r '.value' \
  | (read -r TOK
     curl -fsSL -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' \
       -X POST 'https://api.hetzner.cloud/v1/ssh_keys' \
       -d "$(jq -n --arg name '<name>' --arg pub "$(cat ~/.ssh/id_ed25519.pub)" \
              '{name: $name, public_key: $pub}')") \
  | jq '.ssh_key | {id, name, fingerprint}' )
```

If you upload more than one, switch `vars.HCLOUD_SSH_KEY_ID` to a
comma-separated list of IDs (Cyclenerd's `ssh_key:` accepts that).

## Bumping the server type

1. Edit `.github/workflows/test.yml` → `create-runner` job → `with.server_type:`.
   Current flow: `ccx33` now; if another bump is needed, the next step up is `ccx43` (16 vCPU / 64 GB).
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
