# VIB-60 — Implementation Plan

**Goal:** Set up own release pipeline for the `ciekawy/vibe-kanban` fork — npm publish under `@ciekawy/vibe-kanban` (scoped, public) + GitHub Releases on the fork repo. Docker is **out of scope**.

**Current state observed:**
- `package.json` (root) and `npx-cli/package.json` both name the package `vibe-kanban` (unscoped). Version `0.1.35`.
- Upstream `.github/workflows/build-and-publish.yml` publishes to **GitHub Packages** under `@holagence` (a different fork's leftover) — kept untouched here.
- Upstream `.github/workflows/publish.yml` publishes the official `vibe-kanban` package to npm with R2/Tauri manifest promotion — not what we want for the fork.
- No `CHANGELOG.md` of any kind in the repo.

We add a new, fork-specific workflow alongside existing ones; we do **not** delete or rewrite the upstream workflows in this VIB-60 scope.

---

## TASK-1 — Update npx-cli/package.json for fork scope (XS)

**Title:** Rename npx-cli package to `@ciekawy/vibe-kanban` and align metadata

**Files to modify:**
- `npx-cli/package.json`

**Changes:**
- `name`: `vibe-kanban` → `@ciekawy/vibe-kanban`
- `repository.url`: `https://github.com/BloopAI/vibe-kanban` → `https://github.com/ciekawy/vibe-kanban`
- `author`: `bloop` → `ciekawy` (or maintainer of choice)
- `license`: `""` → `Apache-2.0` (match upstream LICENSE file; verify before commit)
- Verify `bin.vibe-kanban` stays `bin/cli.js` (CLI binary name unchanged so `npx @ciekawy/vibe-kanban` still produces a `vibe-kanban` command).
- Verify `files`, `scripts.build`, `scripts.check`, `dependencies`, `engines` are unchanged.

**Acceptance criteria:**
- `npx-cli/package.json` is valid JSON; `cd npx-cli && npm pack --dry-run` lists `bin/` and `dist/` and prints package id `@ciekawy/vibe-kanban@0.1.35`.
- `pnpm run check:npx-cli` passes (no TS regressions).
- Root `package.json` `bin` mapping still works (it points at `npx-cli/bin/cli.js` regardless of name).

**Size:** XS

---

## TASK-2 — Create CHANGELOG-fork.md (XS)

**Title:** Add fork changelog scaffold with format spec and inaugural entry

**Files to create:**
- `CHANGELOG-fork.md` (repo root, alongside `README.md`)

**Content shape:**
- Header explaining: this changelog covers **fork-only** changes on top of upstream `BloopAI/vibe-kanban`. For upstream history see upstream releases.
- Format: [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) sections (`Added`, `Changed`, `Fixed`, `Removed`, `Security`), reverse-chronological.
- Versioning: SemVer; fork tracks its own `vX.Y.Z` tag line, currently inheriting `0.1.35` from upstream as the baseline.
- Heading format (canonical, used by the extractor): `## [X.Y.Z] - YYYY-MM-DD` — Keep a Changelog format, no `v` prefix in the heading, ASCII hyphen-space separator. Tag names keep the `v` prefix (`vX.Y.Z`); the heading does not.
- First entry (`## [Unreleased]` placeholder) plus a `## [0.1.35-fork.0] - 2026-05-05` entry describing: forked from upstream `0.1.35`, HoliCode bootstrap (VIB-59), gitignore restored for `.holicode/`, no functional changes yet.

**Acceptance criteria:**
- File exists at repo root and renders cleanly on GitHub.
- Format matches Keep a Changelog (sections, anchors).
- Documented contract: every release tag `vX.Y.Z` MUST have a matching `## [X.Y.Z] - YYYY-MM-DD` heading (no `v` prefix in heading); the release workflow extracts that section verbatim into the GitHub Release body.

**Size:** XS

---

## TASK-3 — Create release-fork.yml workflow (S)

**Title:** Add `.github/workflows/release-fork.yml` — npm publish + GitHub Release on `v*.*.*` tags

**Files to create:**
- `.github/workflows/release-fork.yml`

**Workflow shape (see runbook for detail):**
- `on: push: tags: ['v*.*.*']` and `workflow_dispatch` with two inputs: `version` (string, required) and `dry_run` (boolean, default `false`).
- Single job `release` on `ubuntu-latest`, permissions `contents: write` (no `id-token: write` until OIDC trusted publishing is set up — see runbook).
- **Validation step** (runs before any build/publish): tag matches `^v[0-9]+\.[0-9]+\.[0-9]+$`, tagged commit is contained in `origin/main` (`git merge-base --is-ancestor`), and version in tag matches the `version` field in both `package.json` and `npx-cli/package.json`. Fail the workflow on mismatch.
- Steps: checkout → validate (above) → setup Node 22 / pnpm 10.13.1 → `pnpm install --frozen-lockfile` → `pnpm run check` → `pnpm run lint` → `pnpm run build:npx` → `cd npx-cli && npm pack --ignore-scripts` → `npm publish "$TARBALL" --access public` (uses `NODE_AUTH_TOKEN` from `secrets.NPM_TOKEN`; **no `--provenance` flag** until OIDC trusted publishing is configured on npm side) → extract changelog section for tag → `softprops/action-gh-release@v2` with the `.tgz` attached.
- Publish + Release steps are gated by `if: github.event_name == 'push' || inputs.dry_run != true` so a `workflow_dispatch` run with `dry_run: true` builds and packs but does not publish.
- Concurrency group `release-fork` to prevent double-publish.
- Tag-pattern guard at the trigger level (`tags: ['v*.*.*']`) plus the validation step's regex naturally exclude `remote-*` and pre-release tag patterns — no separate skip needed.

**Acceptance criteria:**
- YAML lints clean (`actionlint` if available, or GitHub's parser when committed).
- A `workflow_dispatch` run with `dry_run: true` builds and packs without publishing or creating a release.
- A real `vX.Y.Z` tag push (tag matches the regex and points at a commit on `main`) results in: tarball on the GitHub Release, package visible on npm under `@ciekawy/vibe-kanban`, release body contains the matching `CHANGELOG-fork.md` section.
- A tag like `v1.2.3-rc1` or one that points off `main` fails validation before publish; no npm publish occurs.
- Required secret `NPM_TOKEN` is documented in the runbook.

**Size:** S

---

## TASK-4 — Release helper script (S, optional but recommended)

**Title:** Add `scripts/release/release-fork.sh` to automate version bumps + changelog + tag

**Files to create:**
- `scripts/release/release-fork.sh` (executable, `#!/usr/bin/env bash`, `set -euo pipefail`)
- `scripts/release/extract-changelog.sh` (used by both the script and the workflow)

**Behavior:**
- Argument: `X.Y.Z` (semver — reject anything else).
- Refuse to run if working tree is dirty or current branch ≠ `main`.
- Update `version` in `package.json` and `npx-cli/package.json` to `X.Y.Z` (use `npm version --no-git-tag-version --workspaces=false` or `jq`).
- Insert `## [X.Y.Z] - YYYY-MM-DD` heading (Keep a Changelog format, no `v` prefix, ASCII hyphen-space) into `CHANGELOG-fork.md` above the latest entry; open `$EDITOR` if the `[Unreleased]` section is empty.
- `git add` the three files, `git commit -m "chore(release): vX.Y.Z"`, `git tag -a vX.Y.Z -m "vX.Y.Z"`.
- Print push instructions; **does not** push automatically.
- `extract-changelog.sh vX.Y.Z` strips the `v` prefix from its argument, then prints the section between `## [X.Y.Z]` and the next `## [`-heading. Used by both the helper script (sanity check) and the release workflow (release-body source).

**Acceptance criteria:**
- Running `bash scripts/release/release-fork.sh 0.1.36` from a clean `main` produces exactly one commit + one annotated tag `v0.1.36`, with both `package.json` files at `0.1.36` and `CHANGELOG-fork.md` containing a new `## [0.1.36] - <today>` section.
- `bash scripts/release/extract-changelog.sh v0.1.36` prints only the `[0.1.36]` section (and accepts both `v0.1.36` and `0.1.36` as input).
- Script exits non-zero with a clear message on dirty tree, wrong branch, or invalid version.

**Size:** S

---

## Sequencing and dependencies

- TASK-1 and TASK-2 are independent; can be done in parallel.
- TASK-3 depends on TASK-1 (needs the scoped name) and TASK-2 (needs the changelog file format).
- TASK-4 is optional for the first release (can be done by hand per the runbook) but recommended before the second.

## Out of scope (explicit)

- Docker images / docker-publish workflow.
- Tauri desktop builds and R2 update manifest promotion.
- Removing or modifying upstream `build-and-publish.yml` (`@holagence` GitHub Packages) and `publish.yml` (upstream npm) — left untouched; future cleanup task if/when the fork diverges enough to drop them.
