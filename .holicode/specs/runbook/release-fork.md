# Release Runbook — ciekawy/vibe-kanban Fork

This runbook describes how releases are produced for the fork. The fork ships **only** as an npm package (`@ciekawy/vibe-kanban`, scoped, public) plus a GitHub Release on the `ciekawy/vibe-kanban` repo. Docker images, R2/Tauri update manifests, and the relay/remote workflows from upstream are **out of scope** here.

## Trigger

Releases are triggered by pushing a tag matching `v*.*.*` (e.g. `v0.1.36`, `v0.1.50-rc.1`) on `ciekawy/vibe-kanban`. The workflow `.github/workflows/release-fork.yml` listens for `push` on `tags: ['v*.*.*']`. The trigger is a glob — GitHub Actions cannot enforce annotated-only or main-only at trigger time, so the workflow MUST validate both before publishing:

1. The tag name matches the strict regex `^v[0-9]+\.[0-9]+\.[0-9]+(-(rc|beta|alpha|next)\.[0-9]+)?$`.
2. The tagged commit is contained in `origin/main` (`git merge-base --is-ancestor "$GITHUB_SHA" origin/main`).
3. The version in the tag matches the `version` field in both `package.json` (root) and `npx-cli/package.json`.

If any check fails, the workflow exits with a non-zero status before any publish step. The release script (TASK-4) is the easy path to keep these in sync; the workflow gate is the safety net.

## What the workflow does

1. Checkout the tagged commit.
2. Setup Node 22 + pnpm 10.13.1 (matches upstream env).
3. `pnpm install --frozen-lockfile`.
4. `pnpm run check` and `pnpm run lint` (gate the release on existing checks).
5. `pnpm run build:npx` — produces `npx-cli/bin/cli.js` and `npx-cli/dist/**` via the existing `local-build.sh` + `build:npx-cli` chain.
6. `cd npx-cli && npm pack --ignore-scripts` — produces `ciekawy-vibe-kanban-<version>.tgz` (npm scoped tarball naming).
7. Publish to npm using `NODE_AUTH_TOKEN` from `secrets.NPM_TOKEN`. Stable versions publish to npm `latest`; pre-release suffixes publish to the matching dist-tag (`rc`, `beta`, `alpha`, `next`). (See "Secrets required" below for why provenance is deferred.)
8. Create a GitHub Release for the tag using `softprops/action-gh-release@v2`:
   - title: `vibe-kanban-fork v<version>`
   - body: extracted excerpt from `CHANGELOG-fork.md` for the matching version (script `scripts/release/extract-changelog.sh` or inline awk).
   - assets: the `.tgz` produced in step 6.
   - `prerelease: false`, `draft: false`.

The workflow does **not** touch R2, does not promote any update manifest, and does not dispatch any external repo (those upstream steps are removed in the fork-specific workflow).

## Modes

The workflow supports three operational modes. The tarball is uploaded as a workflow artifact (`ciekawy-vibe-kanban-<version>`, retained 90 days) in **all** modes — including dry runs — so it can always be downloaded from the GitHub Actions run page.

### 1. Tag push (default behaviour)

Pushing a tag matching `v*.*.*` builds, packs, publishes to npm, and creates a GitHub Release with the `.tgz` attached. This is the standard release path used for every public release.

```sh
git push origin vX.Y.Z
```

### 2. `workflow_dispatch` with `dry_run: true`

Builds and packs the `.tgz` only. **No** npm publish, **no** GitHub Release. The tarball is still uploaded as a workflow artifact so it can be downloaded for inspection. Use this to validate that a tag will produce a clean build before committing to a publish.

```sh
gh workflow run release-fork.yml \
  -f version=vX.Y.Z \
  -f dry_run=true
```

### 3. `workflow_dispatch` with `dry_run: false, publish_npm: false`

Builds, packs, uploads the artifact, and creates the GitHub Release with the `.tgz` attached. **Skips npm publish.** Useful for pre-publish validation, or for letting users install directly from the GitHub Release URL (e.g. `npm install https://github.com/ciekawy/vibe-kanban/releases/download/vX.Y.Z/ciekawy-vibe-kanban-X.Y.Z.tgz`) without committing to a permanent npm version.

```sh
gh workflow run release-fork.yml \
  -f version=vX.Y.Z \
  -f dry_run=false \
  -f publish_npm=false
```

If a later decision is made to publish the same tag to npm, re-trigger via `workflow_dispatch` with `publish_npm=true`:

```sh
gh workflow run release-fork.yml \
  -f version=vX.Y.Z \
  -f dry_run=false \
  -f publish_npm=true
```

Re-pushing an already-existing remote tag (`git push origin vX.Y.Z`) is a no-op and will **not** emit a new `push` event; it cannot be used to retrigger the publish path. Force-updating the remote tag to fire a new `push` event is unsafe for releases (it rewrites release history and breaks anyone already pinned to the SHA) — always use `workflow_dispatch` instead.

## Manual release procedure

When the maintainer cuts a release locally:

1. Pick the next version `X.Y.Z` (semver — patch for bugfixes, minor for fork-only features).
2. Run `scripts/release/release-fork.sh X.Y.Z` (TASK-4). The script:
   - bumps `version` in `package.json` and `npx-cli/package.json`,
   - prepends a `## [X.Y.Z] - YYYY-MM-DD` section to `CHANGELOG-fork.md` (Keep a Changelog format; opens `$EDITOR` to fill it),
   - commits with message `chore(release): vX.Y.Z`,
   - creates an annotated tag `vX.Y.Z`,
   - prints a confirmation prompt before pushing.
3. After review: `git push origin main && git push origin vX.Y.Z`.
4. The workflow runs; monitor it under GitHub Actions → "Release Fork".
5. Verify on https://www.npmjs.com/package/@ciekawy/vibe-kanban and on the GitHub Releases page.

If the script is unavailable, the same can be done by hand: edit both `package.json` files, edit `CHANGELOG-fork.md`, commit, tag, push.

## Pre-release lane

Pre-releases use semver prerelease tags such as `v0.1.50-rc.1`.

- Tag format: `vX.Y.Z-<suffix>.N`, where `<suffix>` is one of `rc`, `beta`, `alpha`, or `next`.
- npm dist-tag mapping: `rc`/`beta`/`alpha`/`next` publish with `npm publish --tag <suffix>`; versions without a prerelease suffix publish to `latest`.
- Install the current release-candidate lane with `npm install -g @ciekawy/vibe-kanban@rc` (swap `rc` for `beta`, `alpha`, or `next` as needed).
- In `CHANGELOG-fork.md`, use a heading like `## [0.1.50-rc.1] - YYYY-MM-DD`.

## Secrets required

Configured in `Settings → Secrets and variables → Actions` of `ciekawy/vibe-kanban`:

- `NPM_TOKEN` — npm automation token with publish rights to `@ciekawy/*`. Used as `NODE_AUTH_TOKEN`. Required for the first release pipeline.
- `GITHUB_TOKEN` — provided automatically; needs `contents: write` for the Release.

**Provenance** is intentionally deferred for the v1 pipeline to keep the workflow minimal. npm supports two enable paths whenever the project is ready:

- **(a) Keep token auth, add provenance.** Add `permissions: id-token: write` to the workflow, keep `NPM_TOKEN`/`NODE_AUTH_TOKEN`, and re-add `--provenance` to the publish command. GitHub Actions issues an OIDC token that npm uses to mint a provenance attestation while the `NPM_TOKEN` continues to authenticate the publish.
- **(b) Migrate to npm trusted publishing.** Configure `@ciekawy/vibe-kanban` as a trusted publisher on npmjs.com pointing at this workflow, then drop `NPM_TOKEN` entirely; `id-token: write` + `--provenance` is sufficient. This is the longer-term direction.

Neither is required for the first release; both can ship as a follow-up without changing the surrounding workflow shape.

## Rollback

npm publishes are immutable. To withdraw a bad release at version `X.Y.Z`:
1. `npm deprecate @ciekawy/vibe-kanban@X.Y.Z "broken — use X.Y.(Z+1)"` (the next patch version).
2. Cut the fix as `X.Y.(Z+1)` immediately following the same procedure (or bump `Y` if the fix is non-trivial).
3. Edit the GitHub Release to mark it as deprecated in the body.

Do **not** `npm unpublish` unless the release is < 72h old and contains secrets — it breaks downstream installs.
