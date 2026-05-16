<!--
template_type: dispatch-template
handoff_id: "hct-1-dispatch-template"
created: "2026-05-16T15:55:00Z"
status: "pending — VK API was down at original dispatch attempt"
priority: "high"
-->

# HCT-1 dispatch template (ready to fire when VK API recovers)

Use this A2A prompt body verbatim in `mcp__vibe_kanban__start_workspace`. Parameters:

- `name`: `"HCT-1: holichat initial repo setup (scaffold only, no migration)"`
- `executor`: `"CLAUDE_CODE"`
- `repositories`: `[{"repo_id": "a972fe16-af39-428e-9179-e772acede774", "branch": "feature/agent-shell-poc"}]`
- `issue_id`: **OMIT** — HCT-1 is in a different VK project (Holichat: `8587dc79-013e-4b53-9ccb-bbd8ffa65dad`); cross-project link may glitch. Reference HCT-1 only in commit messages.
- `prompt`: see below.

When you fire it, **bump the invocation_id timestamp** (`2026-05-16T15:55:00Z-hct1` → current time + `hct1`).

---

```
---
a2a_version: "1.0"
invocation_id: "<UPDATE-TO-CURRENT-TIME>-hct1"
from_session_id: "<YOUR-ORCHESTRATOR-SESSION-ID>"
intent: dispatch
callback_session_id: "<YOUR-ORCHESTRATOR-SESSION-ID>"
max_hops: 1
---

You are the workspace for **HCT-1 — Initial repo setup for HoliChat**.
The HCT-1 issue is in a different VK project (Holichat, org
`97932257-efb1-450d-9160-caa43f958dbf`, project
`8587dc79-013e-4b53-9ccb-bbd8ffa65dad`, issue id
`f4da4e62-b321-4906-8127-4d9643ca5256`). Cross-project workspace link
not used; full mandate is in this prompt.

## Critical context

This is **STEP 1 of 2** in the holichat extraction sequence:
- **STEP 1 (this issue, HCT-1)**: create the private GitHub repo
  `ciekawy/holichat` + scaffold it with `.github/workflows/`, README
  placeholder, LICENSE placeholder, .gitignore, PR template. **NO code
  migration in this step.** The repo waits for STEP 2.
- **STEP 2 (later)**: `git filter-repo` transplant of
  `experiments/agent-shell/` + `.holicode/specs/agent-shell/` from
  vibe-kanban fork into holichat. Filed as separate issue after user
  sign-off on VIB-182 (PoC wrap-up).

Per the **VIB-166 extraction blueprint** in vibe-kanban project, the
new repo MUST have CI scaffolded from day one — single Bun job, no
Rust matrix, no pnpm workspace.

## Bootstrap

1. Read `.claude/skills/agent-session-protocol/SKILL.md`.
2. The worktree is a vibe-kanban checkout at `feature/agent-shell-poc`.
   **DO NOT modify the vibe-kanban repo.** Use the worktree as a base
   camp for `gh` CLI ops and local scaffolding in
   `~/holichat-init/`.

## Scope

### 1. Create the private GH repo

- Owner: **`ciekawy`** (assumption; if `gh repo create` rejects on
  ownership OR you have doubt, ask user via this workspace's chat
  BEFORE creating).
- Repo name: **`holichat`** | Visibility: **private**
- Description: `"HoliChat — agent chat surface (extraction-in-progress from vibe-kanban fork experiments/agent-shell/)"`

```bash
gh repo create ciekawy/holichat \
  --private \
  --description "HoliChat — agent chat surface (extraction-in-progress from vibe-kanban fork experiments/agent-shell/)" \
  --add-readme=false
```

If `--add-readme=false` unsupported, omit and overwrite in initial
commit step.

### 2. Local scaffolding

```bash
mkdir -p ~/holichat-init
cd ~/holichat-init
git init -b main
git remote add origin git@github.com:ciekawy/holichat.git
```

### 3. Files (UTF-8, LF, no trailing whitespace)

#### `README.md`

```markdown
# HoliChat

Agent chat surface — chat-first UX for orchestrating coding agents
(Claude Code, Codex, others), with first-class support for VibeKanban
session import + live co-drive.

> **Status: extraction in progress.** The implementation currently lives
> in the [vibe-kanban fork](https://github.com/ciekawy/vibe-kanban/tree/feature/agent-shell-poc/experiments/agent-shell)
> under `experiments/agent-shell/`. This repo holds the initial
> scaffolding; full commit-history transplant lands post PoC sign-off
> (tracker: vibe-kanban#VIB-182 sign-off → vibe-kanban#VIB-166 extraction
> → HCT-2 migration).

## Roadmap

See:
- vibe-kanban#VIB-98 — agent-shell PoC epic
- vibe-kanban#VIB-166 — repo extraction blueprint
- vibe-kanban#VIB-167 + appendix B — MCP integration decisions
- vibe-kanban#VIB-181 — holichat-mcp Phase 1

## License

TBD.
```

#### `LICENSE`

```
TBD — license decision pending. See HCT-1.
```

#### `.gitignore`

Copy from vibe-kanban worktree:
`cat <worktree>/experiments/agent-shell/.gitignore` →
`~/holichat-init/.gitignore`.

#### `.github/workflows/ci.yml`

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

jobs:
  ci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v1
        with:
          bun-version: latest
      - name: Sanity (no-op until code lands)
        run: |
          echo "HoliChat CI placeholder. STEP 2 (HCT-2 migration) will populate."
          test -f README.md
```

#### `.github/workflows/release.yml`

```yaml
name: Release

on:
  workflow_dispatch:

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - run: echo "Release workflow placeholder — fill when first tag is cut (post HCT-2)."
```

#### `.github/dependabot.yml`

```yaml
version: 2
updates:
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
```

#### `.github/PULL_REQUEST_TEMPLATE.md`

```markdown
## Summary

## Test plan

- [ ]

## Refs
```

### 4. Initial commit + push

```bash
cd ~/holichat-init
git add .
git commit -m "$(cat <<'EOF'
chore: initial repo scaffolding (HCT-1)

Pre-migration scaffolding for HoliChat — agent chat surface extracted
(in-progress) from vibe-kanban fork experiments/agent-shell/.

Sequence: HCT-1 (this) → user dogfooding + sign-off on
vibe-kanban#VIB-182 → vibe-kanban#VIB-166 extraction blueprint
executes (filter-repo transplant) → HCT-2 brings populated code +
replaces CI placeholder.

Refs: HCT-1, vibe-kanban#VIB-166, vibe-kanban#VIB-98
EOF
)"
git push -u origin main
```

### 5. Verify CI

```bash
gh run list -R ciekawy/holichat -L 1
gh run watch  # if available
```

### 6. Branch protection (loose for v0.1)

```bash
gh api -X PUT "repos/ciekawy/holichat/branches/main/protection" \
  --input - <<'EOF'
{
  "required_status_checks": null,
  "enforce_admins": false,
  "required_pull_request_reviews": null,
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
EOF
```

## Acceptance signal — A2A callback

When done, send to orchestrator:

- `intent: callback`
- `in_response_to: <the invocation_id you fired with>`
- `status: complete | partial | error`
- `max_hops: 0`
- body: repo URL, initial commit SHA, CI run URL, any drift from spec.

If `gh` unauthenticated / rate-limited / `ciekawy` ownership rejected →
`partial` immediately asking user input rather than blocking.

## What NOT to do

- Don't touch vibe-kanban repo.
- Don't migrate code from `experiments/agent-shell/` — that's HCT-2.
- Don't add MIT/Apache LICENSE without user approval.
- Don't set up branch protection beyond force-push/delete (loose v0.1).

Good luck.
```
