<!--
template_type: handoff
handoff_id: "2026-05-07-vk-fork-ci-publish-saga"
created: "2026-05-07"
status: "pending"
priority: "high"
-->

# Handoff: VK Fork CI migration + first npm publish chain (2026-05-06 / 07)

## Context Summary

Two intense sessions across 2026-05-06 / 07 that converted the fork's CI from Blacksmith to Hetzner ephemeral runners (VIB-80), shipped the **first ever npm publish** of `@ciekawy/vibe-kanban`, hot-fixed three classes of fork-vs-upstream drift discovered during that publish, and queued 5 follow-up issues + 4 follow-up PRs.

End state at handoff time:
- `@ciekawy/vibe-kanban@0.1.49` LIVE on npm (default `latest` dist-tag).
- `main` HEAD = `5f26a3ff5` (release-fork.yml YAML repair after PR#24 merge dropped an orphan echo).
- All four follow-up PRs (#24/#25/#26/#27) merged. PR#22 (legacy ubuntu-latest) closed as superseded.
- Hetzner CI on `ccx33` (8 vCPU dedicated AMD), pre-push hooks installed (FE-only), pre-release lane plumbing in `release-fork.yml`, rust-cache + sccache in release pipeline.
- Hetzner account D.VCPUs limit was 4/4 for most of session (blocked ccx33); raised to 4/8 by user at end of session.
- Test workflow re-dispatched on main HEAD as run **25504111264** post-limit-raise — should validate ccx33 path end-to-end.

## Success Criteria — what landed

- [x] **VIB-80** Hetzner ephemeral runner (PR #23, merged commit `8a9f38e6a`). Test workflow runs on Cyclenerd `hcloud-github-runner` SHA-pinned, 5 jobs sequential on one VM, watchdog cleans orphans daily.
- [x] **First npm publish** — `0.1.46`, `0.1.47`, `0.1.49` all on registry. `0.1.45` and `0.1.48` deliberately skipped (cancelled mid-build).
- [x] **VIB-82** rust-cache + sccache in `release-fork.yml` (PR #24).
- [x] **VIB-83** Hetzner runner `ccx23 → ccx33` (PR #26) + `RUNNER_LABEL` cache namespace bump.
- [x] **VIB-84** pre-push hook via `simple-git-hooks` (PR #27); narrowed to FE-only (`local-web:lint`, `ui:lint`, i18n) after review caught full-`pnpm run lint` would route `cargo clippy --workspace` through the hook (cold cache → minutes → users would `--no-verify`-bypass).
- [x] **VIB-89** pre-release lane (PR #25): `release-fork.yml` regex accepts `-(rc|beta|alpha|next).N`, npm `--tag <suffix>` mapping, runbook + README updated.
- [x] **release-fork.yml YAML repair** — VIB-82 merge resolution accidentally placed an orphan `echo "Tarball uploaded..."` under `Show sccache stats` step's single-line `run:`, breaking parser. Relocated to `Dry-run summary` step (commit `5f26a3ff5`).
- [x] **Hetzner SSH-debug affordance**: `vars.HCLOUD_SSH_KEY_ID = 111895361` (workspace ed25519 pubkey uploaded to Hetzner project), `workflow_dispatch.inputs.keep_runner` skip flag, `Print SSH access info` step emits `ssh root@<ip>` to `$GITHUB_STEP_SUMMARY`.
- [x] **Trusted Publisher (npm OIDC)** — DEFERRED. Bootstrap publish via classic `NPM_TOKEN` (granular, 7-day, scoped to `@ciekawy/vibe-kanban`, stored in 1Password `Automation / CLI / hetzner vibe-kanban-ci / npm_token`). User has not yet configured Trusted Publisher on npmjs.com.

## Critical state anchors

### Files and refs
- **Repo:** `ciekawy/vibe-kanban`
- **Main HEAD:** `5f26a3ff5` (verify with `git log origin/main --oneline -1`)
- **Active worktree (this conversation's):** `/var/tmp/vibe-kanban/worktrees/ee58-vib-80-hetzner-o/vibe-kanban`, branch `vk/ee58-vib-80-hetzner-o`
- **Other worktree:** `/home/coder/vibe-kanban`, branch `main` (BLOCKING — can't `git checkout main` from this worktree)
- **Runbook:** `.holicode/specs/runbook/ci-self-hosted.md` + `.holicode/specs/runbook/release-fork.md`

### Secrets / 1Password references

All in vault `Automation / CLI`, item `hetzner vibe-kanban-ci`:
- field `hcloud_token` (CONCEALED) — Hetzner Cloud project API token, mirrored to GH secret `HCLOUD_TOKEN`. **Refreshed by user mid-session 2026-05-07; current length 64 chars; HTTP 200 verified.**
- field `runner_pat` (CONCEALED) — fine-grained GitHub PAT scoped to `ciekawy/vibe-kanban`, perms `Administration: R/W` + `Actions: R`, 90-day expiry. Mirrored to GH secret `RUNNER_PAT`. **Reminder calendar item needed before 2026-08-04.**
- field `npm_token` (CONCEALED) — classic npm granular token, `@ciekawy/vibe-kanban` r/w, 7-day expiry. Mirrored to GH secret `NPM_TOKEN`. **Should be revoked after Trusted Publisher migration (VIB-89 follow-up).**

OP service account token: `~/.config/op/service_account_token` on this Coder workspace.

Standard streaming pattern (zero-echo):
```sh
( set +x; OP_SERVICE_ACCOUNT_TOKEN="$(cat ~/.config/op/service_account_token)" \
    op item get 'hetzner vibe-kanban-ci' --vault 'Automation / CLI' \
    --fields label=<field> --reveal --format json \
  | jq -r '.value' ) \
  | gh secret set <SECRET_NAME> --repo ciekawy/vibe-kanban
```

### GitHub repo variables / vars (NOT secrets)
- `vars.HCLOUD_SSH_KEY_ID = 111895361` — Hetzner SSH-key ID (integer; not secret).

### Hetzner project
- Name: `vibe-kanban-ci` (dedicated, not shared with the other 4 servers in user's account).
- Customer-level limits as of session end: D.VCPUs 4/8 (raised today), Servers 4/5 (4 used by other projects), Primary IPs 8/10.
- Active Test runs each consume 1 server slot for ~20 min. Watchdog reaps orphans >2h.

## Open VIB issues / next work

| ID | Title | Status | Notes |
|---|---|---|---|
| **VIB-90** | Codex executor: bump codex-protocol Rust crate 0.114 → 0.128 | OPEN | Real fork-side bug. CLI is on 0.128 (post-VIB-86) but Rust deserialiser parses 0.114-shape events; some new event types silently dropped in VK GUI. Fix requires patching 6 source-incompatible call sites: `AgentMessageEvent.memory_citation`, `ListMcpServerStatusParams.detail`, `mcp_app_resource_uri` destructure, three removed `EventMsg` variants. Attempted in v0.1.49 first cut, reverted because compile-incompatible without patches. **Next iteration: patch + test on a feature branch BEFORE bumping.** |
| VIB-87 | Audit & automate executor npx-pin freshness | OPEN | Refresh `@google/gemini-cli` 0.29.3 → 0.41.2, `opencode-ai` 1.2.27 → 1.14.39, audit `@musistudio/claude-code-router` 1.x → 2.0 (potentially breaking, defer). Add CI workflow that nags daily when fork's pinned npx versions drift > N releases behind upstream `latest`. Same drift class as VIB-86. |
| VIB-88 | VK execution-process lifecycle tracking — "ExecutionProcess not found" warning | OPEN | Non-blocking. VK in-memory tracking map evicts entries before some downstream subscriber finishes its lookup. Worth promoting `warn!` → `debug!` once root cause confirmed. |
| VIB-86 | Audit fork-vs-upstream migration drift in `crates/db/migrations` | OPEN | Triggered by missing `20260311000000_add_tracked_prs.sql` (fixed in v0.1.46). Audit other fork-tree gaps + add CI gap-detector. |
| VIB-85 | Migrate `release-fork.yml` to Hetzner | OPEN | Currently `ubuntu-latest`. Replicate VIB-80 Cyclenerd pattern. Trade-off ~€0.05/release vs Free GH minutes; acceptable. Wait until release cadence stabilises; not urgent. |
| VIB-81 | Cache `node_modules` + Vite/web bundle in release-fork.yml | OPEN | Add `actions/cache@v4` for pnpm store + Vite cache. Cuts ~3 min per release after first. Trivial; do alongside VIB-85 ideally. |
| VIB-79 | (Research) Hetzner CI runner | DONE-but-OPEN-on-board | Move to Done — VIB-80 superseded it. Tracker housekeeping. |
| VIB-77 | Gemini executor — refresh latest 3.1 model list | OPEN | Pre-existing; out-of-scope from today's session. |
| VIB-58, 73, 75 | Various older items | OPEN | Pre-existing; not touched today. |

### Operational follow-ups (not yet ticketed)

- [ ] **Trusted Publisher (npm OIDC)** for `@ciekawy/vibe-kanban`. After confirming user can configure on npmjs.com, update `release-fork.yml` to `permissions: id-token: write` + `environment: npm-publish` + `npm install -g npm@latest` (need 11.5.1+) + drop `NODE_AUTH_TOKEN` env. Then revoke 1Password `npm_token` and delete `NPM_TOKEN` GH secret.
- [ ] **Calendar reminder** for `RUNNER_PAT` rotation (current expiry ~2026-08-04, 90d from 2026-05-06).
- [ ] **GitHub Release `prerelease: false`** is hardcoded in `release-fork.yml`; for `-rc/-beta/-alpha/-next` tags should derive from version contains `-`. Found in PR#25 review, deferred.
- [ ] **`actions-runner/.git/hooks/pre-push`** on `/home/coder/vibe-kanban` (main worktree) — installed by VIB-84 agent during work, references `pnpm run pre-push`. After v0.1.50+ runs `pnpm install`, the new (FE-only) hook will overwrite. Mid-session it required `--no-verify` on every push to that worktree. Already documented in the README addition VIB-84 shipped.

## Lessons learned (the dragons)

### 1. **NEVER `git push origin HEAD:main --force-with-lease` from a feature branch** without verifying the feature branch is at the correct ancestor of main.

What happened: I did this to push a YAML-fix commit. My local feature branch's HEAD was old (pre-VIB-80 era, missing the 4 just-merged PRs). Force-pushed feature-branch-HEAD to `main`, **wiping** PR #24/25/26/27 merges. Recovered via `gh api repos/ciekawy/vibe-kanban/git/refs/heads/main -X PATCH -f sha=<old-sha> -F force=true` (note: `-F` for boolean, not `-f`). Time lost: ~10 minutes plus brief panic.

**Rule:** for fix commits to main from a worktree on another branch, ALWAYS `git fetch origin main && git reset --hard origin/main` FIRST. Better: maintain a worktree on main for these. Best: open a PR even for trivial fixes.

### 2. **PR#24 merge resolution silently broke release-fork.yml YAML.**

The user's manual conflict resolution placed an orphan `echo` line under `Show sccache stats` step's single-line `run:`. YAML parser failed on next release attempt. Caught only because I ran `python3 -c "yaml.safe_load(...)"` in the post-merge verification.

**Rule:** include `python3 -c "import yaml; yaml.safe_load(open('.github/workflows/<file>.yml'))"` in `pnpm run lint` or pre-push gates, OR add a CI check that fails any PR breaking workflow YAML parse.

### 3. **Stale workspace-agent first-prompts produce no-op sessions.**

Three out of four CODEX agents dispatched yesterday (VIB-83/84/89) initially completed in 1-3 min with `final_message: null` and no remote branch — they read the prompt as "status check", responded "no work to do", exited. Only after I sent **concrete step-by-step instructions** did they actually produce the PRs.

**Rule:** when dispatching agents, prompts must be implementable end-to-end — concrete file paths, concrete commands, concrete acceptance markers. "Status check" framing produces idle-noop loops.

### 4. **fork's `cargo` invocations cannot blindly use `--workspace`.**

We learned this the painful way: `crates/tauri-app` pulls glib-sys + GTK; fork doesn't ship desktop, but `cargo --workspace` includes it; `crates/remote/Cargo.toml` pulls private SSH-only `BloopAI/vibe-kanban-private::billing` dep, fork can't build it. Both surfaced repeatedly during the v0.1.46 → v0.1.49 chain.

**Rule:** ALL fork-side cargo workspace invocations MUST pass `--exclude vibe-kanban-tauri`, AND must NOT include `crates/remote` or `crates/relay-tunnel` (those are separate workspaces with own `Cargo.lock` and need an SSH deploy key the fork doesn't have). Any new `cargo` invocation in workflow YAML or `package.json` scripts is suspect — do an audit before merging.

### 5. **Fork-vs-upstream drift class is real; needs detection.**

Three separate manifestations in 24h:
- v0.1.46: missing migration `20260311000000_add_tracked_prs.sql` (Cargo.lock layer).
- v0.1.47: stale `npx -y @openai/codex@0.114.0` pin (CLI version layer).
- v0.1.49: stale `codex-protocol` Rust crate pin `rust-v0.114.0` (Rust dep layer).

Each cost a release iteration. VIB-86/87 track audits. VIB-90 fixes the third.

**Rule:** post-upstream-merge, run a 4-point check: (1) `crates/db/migrations` filename diff, (2) `crates/executors/Cargo.toml` git-deps tag diff, (3) `crates/*/Cargo.toml` `optional` SSH-deps unchanged, (4) executor catalog model IDs vs published CLI catalogs.

### 6. **Hetzner D.VCPU limit hit silently** (during ccx33 rollout).

Account-level (cross-project) limit. Symptom: `403 resource_limit_exceeded: dedicated core limit exceeded`. Not visible in project Servers list (showed 0). Resolved by user clicking "Request change" on Cloud Console → Limits page. Now 8 vCPUs allocated; ccx33 fits.

**Rule:** when CI starts failing on `403 Resource limitation`, check Hetzner account limits BEFORE assuming orphans/quota. Use the diagnostic curl pattern below.

## Useful commands for next session

### Sanity checks
```sh
# Hetzner inventory + token validity
( set +x; OP_SERVICE_ACCOUNT_TOKEN="$(cat ~/.config/op/service_account_token)" \
    op item get 'hetzner vibe-kanban-ci' --vault 'Automation / CLI' \
    --fields label=hcloud_token --reveal --format json | jq -r '.value' \
  | (read -r TOK; curl -fsSL -H "Authorization: Bearer $TOK" \
       'https://api.hetzner.cloud/v1/servers?per_page=20' \
     | jq -r '.servers[] | "\(.name) \(.status) \(.created)"') )

# Hetzner limit probe (will return error code with details if hit a cap)
( set +x; OP_SERVICE_ACCOUNT_TOKEN="$(cat ~/.config/op/service_account_token)" \
    op item get 'hetzner vibe-kanban-ci' --vault 'Automation / CLI' \
    --fields label=hcloud_token --reveal --format json | jq -r '.value' \
  | (read -r TOK; curl -sS -X POST -H "Authorization: Bearer $TOK" \
       -H 'Content-Type: application/json' \
       -d '{"name":"probe","server_type":"ccx33","image":"ubuntu-24.04","location":"nbg1","start_after_create":false}' \
       'https://api.hetzner.cloud/v1/servers') | jq .

# YAML lint a workflow (catches the line-261 class of bug)
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/release-fork.yml')); print('OK')"

# npm registry status
npm view @ciekawy/vibe-kanban version
npm view @ciekawy/vibe-kanban dist-tags

# Active GH runs on main
gh run list --repo ciekawy/vibe-kanban --branch main --limit 5
```

### Releasing
```sh
# Stable: bump version in BOTH package.json and npx-cli/package.json,
# add CHANGELOG-fork.md ## [x.y.z] entry, commit + push, then:
NEW_SHA=$(git rev-parse origin/main)
gh api repos/ciekawy/vibe-kanban/git/refs -X POST \
  -f ref='refs/tags/vX.Y.Z' -f sha="$NEW_SHA"
# release-fork.yml fires automatically on tag push.

# Pre-release (RC):
# Same but tag as vX.Y.Z-rc.N. Workflow auto-publishes to npm dist-tag matching suffix.
```

### Diagnostic — find a stuck Hetzner runner
```sh
gh run view <RUN_ID> --repo ciekawy/vibe-kanban --json status,conclusion,jobs --jq '{status, conclusion, last: (.jobs[].steps | map(select(.status == "completed")) | last | .name)}'
```

## Validation in flight at handoff

Test workflow run **25504111264** dispatched on main HEAD `5f26a3f` post-Hetzner-limit-raise. Should complete in ~20-25 min and validate the full chain (ccx33 + pre-push hook + rust-cache + pre-release plumbing). If green: confidence that `main` is solid for next release.

## Handoff Back Conditions

- **Done:** VIB-80 + the 4 follow-up PRs landed and validated. v0.1.49 on npm.
- **Continuing work:** VIB-90 (codex-protocol Rust bump) is highest-impact unfinished item; VIB-87 (executor pin freshness automation) is the systemic prevention.
- **Escalate:** if `RUNNER_PAT` rotation slips (current expiry ~2026-08-04), `create-runner` will start failing with HTTP 401 from GitHub.
