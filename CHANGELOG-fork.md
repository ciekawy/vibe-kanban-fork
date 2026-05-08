# Changelog — ciekawy/vibe-kanban Fork

This changelog documents **fork-only** changes layered on top of upstream
[BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban). For the upstream
project's own history, see the
[upstream releases](https://github.com/BloopAI/vibe-kanban/releases).

The format is based on
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and this fork
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The fork
tracks its own `vX.Y.Z` tag line, currently inheriting `0.1.35` from upstream as
the baseline (suffixed with `-fork.N` for fork-only iterations until the fork
diverges enough to bump the SemVer line independently).

## [Unreleased]

### Fixed

- VIB-95: normalized canonical Codex `ReasoningContentDelta` events so the
  CoT panel no longer stays empty for non-default Codex models.

## [0.1.50-rc.7] - 2026-05-07

Sixth hot-fix re-cut. After six release-fork runs (rc.1–rc.6)
attempting to validate the npm Trusted Publisher (OIDC) migration
from VIB-91, **the migration is reverted to classic `NPM_TOKEN`
auth** in this release. Tracked as VIB-95 (separate followup).

### Reverted

- VIB-91 OIDC migration (in `release-fork.yml` only — the npm-side
  Trusted Publisher trust on npmjs.com remains configured but
  unused for now). Restored `NODE_AUTH_TOKEN: secrets.NPM_TOKEN`,
  removed `id-token: write` permission, dropped `--provenance`.

### Why reverted

Empirical evidence across 6 runs:

- **rc.4 + rc.6** (auth placeholder still in `.npmrc`): `npm publish
  --provenance` successfully signed the provenance attestation via
  GitHub Actions OIDC and pushed it to the sigstore transparency log
  (logIndex 1464077703 + 1464293475). However, the actual tarball
  PUT to `https://registry.npmjs.org/@ciekawy%2fvibe-kanban` returned
  `404 Not Found` — npm's "either not found OR no permission" mask.
- **rc.5** (auth fully stripped from `.npmrc`): `ENEEDAUTH` — npm CLI
  did not attempt OIDC fallback at all.

Conclusion: npm CLI 11.14.0 in our setup uses GitHub Actions OIDC
ONLY for provenance signing, NOT for the registry PUT auth. The
public docs imply auto-fallback should work; in practice it does
not for this package + npm CLI combination. Burning ~13 min of
GitHub Actions time per attempt is unsustainable for hill-climbing
on this. VIB-95 will retry OIDC migration as a focused effort with
fresh diagnostic groundwork.

## [0.1.50-rc.6] - 2026-05-07

*Provenance signed (sigstore logIndex 1464293475); PUT failed with
404. Diagnosed as npm CLI not using OIDC for registry auth despite
docs implying it should. See [0.1.50-rc.7] for the actual prerelease
shipped (classic NPM_TOKEN).*

Fifth hot-fix re-cut. rc.5 stripped the `_authToken=` from `.npmrc`
but failed with `ENEEDAUTH` — npm CLI never tried OIDC at all. Reason:
`actions/setup-node` ALSO sets `NODE_AUTH_TOKEN=XXXXX-XXXXX-XXXXX-XXXXX`
as an env var. Even with `.npmrc` cleaned, npm CLI sees this env var
and treats it as a classic-auth signal, skipping the OIDC branch.

### Fixed

- `release-fork.yml` publish step: also `unset NODE_AUTH_TOKEN` after
  stripping `.npmrc`, so npm CLI 11.5+ has no classic-auth signal at
  all and falls through to OIDC token-exchange. Added explicit sanity
  checks that `ACTIONS_ID_TOKEN_REQUEST_URL` /
  `ACTIONS_ID_TOKEN_REQUEST_TOKEN` are present (these are injected by
  GitHub Actions when `id-token: write` is granted).

## [0.1.50-rc.5] - 2026-05-07

*Stripped `_authToken=` from `.npmrc` but `NODE_AUTH_TOKEN` env var
remained, masking OIDC. Result: ENEEDAUTH (npm never attempted OIDC).
See [0.1.50-rc.6] for the actual prerelease shipped.*

Fourth hot-fix re-cut. rc.4 reached the publish step — provenance
attestation was successfully signed and published to the sigstore
transparency log (logIndex 1464077703) — but the actual tarball PUT
returned `404 Not Found`.

Root cause: `actions/setup-node@v4` with `registry-url:` writes a
placeholder line `//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}`
to the user `.npmrc`. With OIDC auth (no `NODE_AUTH_TOKEN` env var
set since we removed it for VIB-91), the placeholder is left as a
literal sentinel `XXXXX-XXXXX-XXXXX-XXXXX`. npm CLI prefers that
bogus auth over the OIDC token-exchange path, so the registry returns
404 (npm's "not found OR no permission" mask).

### Fixed

- `release-fork.yml` publish step: strip the `_authToken=` line from
  `$NPM_CONFIG_USERCONFIG` before invoking `npm publish`. With no
  classic auth in `.npmrc`, npm CLI 11.5+ falls through to the OIDC
  token-exchange path using the GitHub Actions
  `ACTIONS_ID_TOKEN_REQUEST_URL` / `ACTIONS_ID_TOKEN_REQUEST_TOKEN`
  env vars.

## [0.1.50-rc.4] - 2026-05-07

*Provenance attestation signed and published to sigstore transparency
log; package PUT failed with 404 due to setup-node's auth placeholder
overriding the OIDC path. See [0.1.50-rc.5] for the actual prerelease
shipped under the `rc` dist-tag.*

Third hot-fix re-cut. rc.3's npm-upgrade fix (tarball-extract) worked,
but the run still failed downstream at the redundant `Lint` step:
`pnpm run backend:lint` invokes clippy, which the
`dtolnay/rust-toolchain@stable` step does not install by default.

### Fixed

- `release-fork.yml`: **drop the `Lint` step entirely**. Test workflow
  already gates `pnpm run lint` (clippy + ESLint + i18n) on every PR
  and on push to main, so by the time a tag is cut, main has passed
  lint. Re-running here was duplicate work + required adding the
  `clippy` rustup component to this toolchain. Defense-in-depth not
  worth the complexity.
- `release-fork.yml`: drop `crates/remote` from `Swatinem/rust-cache`
  workspaces list. release-fork only builds the npm-shipped binaries
  from the root cargo workspace; crates/remote is a separate workspace
  with a private upstream dependency (`BloopAI/vibe-kanban-private`)
  that requires SSH auth this runner doesn't have, causing a noisy
  (but non-blocking) auth-failure in the post-cache step.

## [0.1.50-rc.3] - 2026-05-07

*Tag pushed and released-fork run reached the build phase, but
failed at the now-removed `Lint` step before publishing. See
[0.1.50-rc.4] for the actual prerelease shipped under the `rc`
dist-tag.*

Second hot-fix re-cut. Both rc.1 and rc.2 release-fork runs failed
at the npm self-upgrade step (`Cannot find module 'promise-retry'` —
[npm/cli#6814](https://github.com/npm/cli/issues/6814)). rc.2's
`--force` flag did not help; the race triggers before that codepath.

Validated locally before retag via the new
`.github/workflows/test-npm-upgrade.yml` smoke workflow
(workflow_dispatch only, ~30s on ubuntu-latest, no Hetzner cost).

### Fixed

- `release-fork.yml` npm-upgrade step: replace
  `npm install -g [--force] npm@<version>` with **direct tarball
  extraction** (download `npm-<version>.tgz`, delete bundled npm,
  move extracted package into `$NODE_PREFIX/lib/node_modules/npm`).
  Bypasses arborist's mid-unload module graph race entirely — no npm
  self-management, no race surface.

### Added (diagnostic)

- `.github/workflows/test-npm-upgrade.yml`: workflow_dispatch-only
  smoke test for the npm-upgrade strategy. Use before any future
  change to release-fork.yml's npm handling — validates in ~30s on
  ubuntu-latest instead of burning a full ~13 min release-fork run
  to discover the same failure mode.

rc.1 and rc.2 tags + failed Action runs remain as historical record;
neither was ever published to the npm registry. All other functional
content of this release matches what rc.1 would have shipped — see
"[0.1.50-rc.1]" placeholder below for the actual feature delta vs
v0.1.49.

## [0.1.50-rc.2] - 2026-05-07

*Tag pushed but never published. Build failed at the npm-upgrade step;
the `--force` flag attempted in this rc did not bypass the race. See
[0.1.50-rc.3] for the actual prerelease shipped under the `rc`
dist-tag.*

## [0.1.50-rc.1] - 2026-05-07

*Tag pushed but never published. Build failed at the npm-upgrade step
before the publish step ran. See [0.1.50-rc.2] for the actual
prerelease shipped under the `rc` dist-tag.*

First **prerelease** of the 0.1.50 line. Cut to validate the npm Trusted
Publisher (OIDC) path end-to-end before promoting to `latest`. Published
under the `rc` dist-tag; install with `npx @ciekawy/vibe-kanban@rc`.

### Added

- **Executor npx-pin drift detection** (VIB-87 Part B): new
  `.github/workflows/check-executor-pins.yml` greps executor `.rs` files for
  semver-pinned `npx` packages, calls `npm view` for each, and writes a drift
  table to the job summary. Runs daily at 06:00 UTC, on `workflow_dispatch`, and
  on PRs touching executor source or the workflow itself. Emits `::warning::`
  annotations for `>= minor` drift; always exits 0 (advisory-only in v1).
  Pin list is derived dynamically — no hardcoding.

### Changed

- CI: `release-fork.yml` switched to npm Trusted Publisher (OIDC) for
  authentication (VIB-91). Removes the long-lived classic `NPM_TOKEN`
  secret in favour of GitHub Actions short-lived id-token exchange.
  Also adds `--provenance` to attach signed SLSA build provenance to
  each published tarball. Requires npm ≥ 11.5.1, installed explicitly
  on the runner since Node 22 ships npm 10.x. **This release is the
  first one published via the OIDC path** — its provenance attestation
  on npmjs.com is the validation gate for tightening Publishing Access
  + revoking the legacy `NPM_TOKEN`.

### Fixed

- Codex executor: bumped `codex-protocol` Rust crate
  `rust-v0.114.0` → `rust-v0.128.0` (and matching
  `codex-app-server-protocol`) to align with the npx CLI pin already
  shipped in v0.1.47 (VIB-90). Six source-incompatible changes were
  patched: new required `detail` field on `ListMcpServerStatusParams`;
  new required `memory_citation` field on `AgentMessageEvent` (two
  construction sites); new `mcp_app_resource_uri` field on
  `McpToolCallBeginEvent` (destructure now uses `..`); three removed
  variants (`ListCustomPromptsResponse`, `ListRemoteSkillsResponse`,
  `RemoteSkillDownloaded`) dropped from the catch-all match arm —
  `ListRemoteSkillsResponse` was renamed to `ListSkillsResponse`
  upstream and is already covered. The catch-all arm now ends with
  `_ => {}` to make future codex bumps less brittle (new variants
  we don't normalise no longer break compilation). Codex CLI 0.128.0
  was already shipped in v0.1.47; this release closes the runtime
  protocol gap.

### DX

- pre-push git hook (VIB-84) runs frontend lint (`local-web:lint` +
  `ui:lint`), i18n consistency, and unused-i18n-keys checks before
  allowing `git push`. Backend Rust clippy is intentionally NOT in the
  pre-push chain — it's too slow on cold cache (CI still gates it).
  Bypass with `git push --no-verify` for legitimate WIP pushes.

## [0.1.49] - 2026-05-07

### Fixed

- **Claude executor model ID** (originally targeted at the cancelled
  v0.1.48). Catalog `id` `opus-4-7` → `claude-opus-4-7`; Claude Code
  CLI 2.x rejects the bare-version form with `"There's an issue with
  the selected model (opus-4-7)…"`. Display name "Opus 4.7" unchanged.
- **Backwards-compat normalisation**: `apply_overrides` rewrites the
  legacy `model_id = "opus-4-7"` value (still present in users'
  `profiles.json::recently_used_models` from earlier fork builds) to
  `claude-opus-4-7` at runtime — no manual profile cleanup needed.

### Deferred (was attempted in this release, reverted)

- **`codex-protocol` Rust crate bump 0.114 → 0.128** was attempted to
  match the v0.1.47 npx CLI bump but the new protocol crate has six
  source-incompatible changes (`AgentMessageEvent.memory_citation`
  required field, `ListMcpServerStatusParams.detail` required field,
  new `mcp_app_resource_uri` field in a destructure pattern, three
  removed `EventMsg` variants: `ListCustomPromptsResponse`,
  `ListRemoteSkillsResponse`, `RemoteSkillDownloaded`). Bump deferred
  to a focused issue (VIB-90) where the executor code can be patched
  in one go. Until then: codex CLI 0.128.0 still streams `AgentMessage`
  / `AgentMessageDelta` events that the 0.114 deserialiser can read
  in serde lenient mode (unknown fields ignored), so the basic GUI
  streaming path remains functional.

### Operational note

v0.1.48 was tagged and started building but cancelled before npm
publish. No version `0.1.48` will appear on the npm registry —
v0.1.49 supersedes it directly.

## [0.1.47] - 2026-05-06

### Fixed

- **Codex executor**: bumped pinned npx version `@openai/codex@0.114.0` →
  `@openai/codex@0.128.0`. The previous pin predates `gpt-5.5` backend
  support — VibeKanban-spawned codex was downloading 0.114.0 even when
  the user's globally-installed CLI was newer, hitting:
      The 'gpt-5.5' model requires a newer version of Codex.
  Catalog already lists `gpt-5.5` (and 5.4 / 5.3-codex / 5.2-codex / etc.);
  the pin now matches.
- **Claude executor**: bumped pinned npx version
  `@anthropic-ai/claude-code@2.1.62` → `2.1.131` (69 patch releases of
  catch-up, broader newer-model support inside the underlying CLI).
  `@musistudio/claude-code-router` held at `1.0.66` for now — 2.0.0 is
  a major bump deferred to follow-up audit.

### Out of scope (deferred to VIB-87)

- `@google/gemini-cli@0.29.3` → 0.41.2 refresh
- `opencode-ai@1.2.27` → 1.14.39 refresh
- `@musistudio/claude-code-router@1.0.66` → 2.0.0 audit
- Automated CI check that fails the build when fork's pinned npx
  versions drift more than N releases behind upstream's published
  `latest`. Same drift class as VIB-86 migration audit.

## [0.1.46] - 2026-05-06

### Fixed

- **Synced missing upstream migration** `20260311000000_add_tracked_prs.sql`
  into `crates/db/migrations/`. The migration creates the `pull_requests`
  table and migrates PR rows out of `merges`. It was present on
  `BloopAI/vibe-kanban@main` but never made it into the fork during a
  prior upstream merge — likely a merge-resolution drop. Symptom on
  fork v0.1.45: any user who had already applied this migration via an
  upstream binary saw `Deployment(Sqlx(Migrate(VersionMissing(20260311000000))))`
  on startup. With the migration restored, fork is in sync with the
  upstream migration line at the dates surrounding the file.

### CI / release pipeline

This is the first fork release whose tarball ships from the
`@ciekawy/vibe-kanban` Hetzner-validated CI baseline (VIB-80 Test
workflow merged into main; `release-fork.yml` continues to run on
`ubuntu-latest` until VIB-85 lands). The v0.1.45 tag line is skipped
on the npm registry — `0.1.46` is the first version to actually publish.

### Operational note

If you have a pre-existing local DB at
`~/.local/share/vibe-kanban/db.v2.sqlite` that includes the
`20260311000000` row in `_sqlx_migrations` (typical for users who
ran upstream BloopAI before installing the fork), v0.1.46 boots
without any DB reset. v0.1.45 would have failed.

## [0.1.45] - 2026-05-05

### Added

- **Opus 4.7 support** in the Claude executor, including a 1M-context variant
  selectable independently from the model (VIB-46 TASK-1).
- **`context_variant_id` field** on `ExecutorConfig` with a backwards-compatible
  deserialiser: legacy stored configs using `model_id = "opus[1m]"` are
  automatically split into `model_id = "opus"` + `context_variant_id = "1m"` on
  read (VIB-46 TASK-2).
- **Frontend context-window selector** — model picker and context-size picker are
  now independent controls in the executor config UI (VIB-46 TASK-4).
- **GPT 5.5** (`gpt-5.5`) added to the Codex/OpenAI executor (VIB-62).
- **OpenCode executor parity**: Opus 4.7 (with 1M variant), GPT 5.5, and
  normalised CoT/thinking entry handling (VIB-63).
- **Fork release pipeline**: scoped npm package `@ciekawy/vibe-kanban`,
  `release-fork.yml` GitHub Actions workflow (publish on `vX.Y.Z` tag),
  `release-fork.sh` version-bump helper, and `extract-changelog.sh` (VIB-60).
- Minimum Rust dev environment: `cargo check --workspace`, `cargo test
  --workspace`, and `pnpm run check` now work in Coder workspaces (VIB-74).

### Changed

- npm package name: `vibe-kanban` → `@ciekawy/vibe-kanban`.

## [0.1.35-fork.0] - 2026-05-05

Inaugural fork release entry. Forked from upstream `0.1.35`. No functional
changes to end-user behaviour yet — this entry exists to establish the fork's
release pipeline and documentation baseline.

### Added

- HoliCode bootstrap: spec-driven workflow scaffolding under `.holicode/`
  (VIB-59).
- Opus 4.7 entry in the Claude executor model catalogue, including a
  `ContextVariant` field on `ModelInfo` to distinguish standard- vs
  extended-context variants of the same base model (VIB-46 TASK-1).
- Default `--effort=high` for Opus and Sonnet executor profiles when no
  explicit effort is configured.

### Changed

- `.gitignore` no longer excludes `.holicode/`; the spec-workflow state is now
  tracked in-repo.

### Fork release process

- This file is the source of truth for fork release notes. Every release tag
  `vX.Y.Z` MUST have a matching `## [X.Y.Z] - YYYY-MM-DD` heading in this
  file (Keep a Changelog format — no `v` prefix in the heading, ASCII
  hyphen-space separator). The release workflow
  (`.github/workflows/release-fork.yml`) extracts that section verbatim and
  uses it as the GitHub Release body.

[Unreleased]: https://github.com/ciekawy/vibe-kanban/compare/v0.1.35-fork.0...HEAD
[0.1.35-fork.0]: https://github.com/ciekawy/vibe-kanban/releases/tag/v0.1.35-fork.0
