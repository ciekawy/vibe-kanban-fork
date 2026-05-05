#!/usr/bin/env bash
# Cut a fork release: bump versions, update CHANGELOG-fork.md, commit, tag.
#
# Usage: scripts/release/release-fork.sh X.Y.Z
#
# Refuses to run on a dirty tree or off `main`. Updates package.json and
# npx-cli/package.json, prepends a `## [X.Y.Z] - YYYY-MM-DD` section to
# CHANGELOG-fork.md, commits as `chore(release): vX.Y.Z`, and creates an
# annotated tag `vX.Y.Z`. Does NOT push — prints the push command.

set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $(basename "$0") X.Y.Z" >&2
  exit 2
fi

version="$1"
tag="v$version"

if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "error: '$version' is not a strict X.Y.Z semver (no pre-release / build metadata allowed here)" >&2
  exit 2
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../.." && pwd)"
cd "$repo_root"

if [[ ! -f package.json || ! -f npx-cli/package.json || ! -f CHANGELOG-fork.md ]]; then
  echo "error: must run from the fork repo root (package.json, npx-cli/package.json, CHANGELOG-fork.md all required)" >&2
  exit 2
fi

# Branch must be main.
current_branch="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$current_branch" != "main" ]]; then
  echo "error: current branch is '$current_branch', releases must be cut from 'main'" >&2
  exit 1
fi

# Working tree must be clean (incl. untracked).
if [[ -n "$(git status --porcelain)" ]]; then
  echo "error: working tree is dirty; commit or stash changes before releasing" >&2
  git status --short >&2
  exit 1
fi

# Tag must not already exist locally.
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  echo "error: tag '$tag' already exists locally" >&2
  exit 1
fi

# Sync with origin so we catch stale-main and remote tag collisions BEFORE
# creating the release commit (instead of at push time).
echo "→ fetching origin main + tags"
if ! git fetch --quiet origin main; then
  echo "error: failed to fetch origin/main (offline? wrong remote?); run with network access or push existing main first" >&2
  exit 1
fi

local_head="$(git rev-parse HEAD)"
remote_head="$(git rev-parse refs/remotes/origin/main)"
if [[ "$local_head" != "$remote_head" ]]; then
  echo "error: local main is not in sync with origin/main" >&2
  echo "  local  HEAD: $local_head" >&2
  echo "  origin/main: $remote_head" >&2
  echo "  run 'git pull --ff-only' (if behind) or 'git push origin main' (if ahead) before releasing" >&2
  exit 1
fi

if [[ -n "$(git ls-remote --tags origin "refs/tags/$tag")" ]]; then
  echo "error: tag '$tag' already exists on origin" >&2
  exit 1
fi

today="$(date -u +%Y-%m-%d)"

bump_pkg_version() {
  local file="$1"
  local target="$2"
  python3 - "$file" "$target" <<'PY'
import json, sys
path, version = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)
data["version"] = version
with open(path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY
}

echo "→ bumping package.json to $version"
bump_pkg_version package.json "$version"

echo "→ bumping npx-cli/package.json to $version"
bump_pkg_version npx-cli/package.json "$version"

echo "→ prepending changelog section [$version] - $today"
python3 - "$version" "$today" <<'PY'
import re, sys
version, today = sys.argv[1], sys.argv[2]
path = "CHANGELOG-fork.md"
with open(path, "r", encoding="utf-8") as f:
    text = f.read()

heading = f"## [{version}] - {today}"

# Keep a Changelog convention: at release time, content accumulated under
# `## [Unreleased]` is PROMOTED into the new release section, leaving
# `[Unreleased]` as an empty placeholder for the next cycle. We also handle
# the empty-`[Unreleased]` and missing-`[Unreleased]` cases.
# Match only the actual release-heading contract (`## [X.Y.Z...]` — version
# starts with a digit), not any `## [` line. A literal `## [foo]` inside a
# fenced code block in the `[Unreleased]` body must NOT be treated as the
# next section boundary.
VERSION_HEADING = re.compile(r"^## \[[0-9]", re.MULTILINE)

unreleased = re.search(r"^## \[Unreleased\][^\n]*\n", text, re.MULTILINE)
if unreleased:
    body_start = unreleased.end()
    next_heading = VERSION_HEADING.search(text, body_start)
    if next_heading:
        body_end = next_heading.start()
        tail = text[body_end:]
    else:
        # No prior versioned section — keep any reference-link footer in the
        # tail so it does not get promoted into the new release body.
        footer = re.search(r"^\[[^]]+\]:[ \t]", text[body_start:], re.MULTILINE)
        if footer:
            body_end = body_start + footer.start()
            tail = text[body_end:]
        else:
            body_end = len(text)
            tail = ""
    body = text[body_start:body_end].strip("\n")

    if body.strip():
        # Promote: empty `[Unreleased]`, body now under the new release section.
        new_block = f"\n{heading}\n\n{body}\n\n"
    else:
        # No promotion needed: just an empty release section under `[Unreleased]`.
        new_block = f"\n{heading}\n\n"

    head = text[:unreleased.end()]
    new_text = head + new_block + tail
else:
    new_section = f"{heading}\n\n"
    first_versioned = VERSION_HEADING.search(text)
    if first_versioned:
        insert_at = first_versioned.start()
        new_text = text[:insert_at] + new_section + text[insert_at:]
    else:
        sep = "" if text.endswith("\n") else "\n"
        new_text = text + sep + "\n" + new_section

with open(path, "w", encoding="utf-8") as f:
    f.write(new_text)
PY

echo "→ staging changes"
git add package.json npx-cli/package.json CHANGELOG-fork.md

echo "→ committing chore(release): $tag"
git commit -m "chore(release): $tag"

echo "→ creating annotated tag $tag"
git tag -a "$tag" -m "$tag"

cat <<EOF

Release $tag prepared on branch '$current_branch'.

Review:
  git show --stat $tag
  bash scripts/release/extract-changelog.sh $tag

Push when ready:
  git push origin main
  git push origin $tag

EOF
