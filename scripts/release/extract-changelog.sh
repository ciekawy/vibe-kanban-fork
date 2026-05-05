#!/usr/bin/env bash
# Extract a single version section from CHANGELOG-fork.md.
#
# Usage: extract-changelog.sh <vX.Y.Z|X.Y.Z> [path-to-changelog]
#
# Prints the lines between `## [X.Y.Z]` (heading match) and the next `## [`
# heading (exclusive). Exits non-zero if the section is not found.
#
# Used by both scripts/release/release-fork.sh (sanity check) and
# .github/workflows/release-fork.yml (release-body source).

set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "usage: $(basename "$0") <vX.Y.Z|X.Y.Z> [path-to-changelog]" >&2
  exit 2
fi

raw_version="$1"
version="${raw_version#v}"

if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9.-]+)?$ ]]; then
  echo "error: '$raw_version' is not a recognised version (expected vX.Y.Z or X.Y.Z, optionally with -suffix)" >&2
  exit 2
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
changelog="${2:-$repo_root/CHANGELOG-fork.md}"

if [[ ! -f "$changelog" ]]; then
  echo "error: changelog not found: $changelog" >&2
  exit 2
fi

# Portable awk (no gawk-only features): walk lines, switch printing on when we
# hit `## [<version>]`, switch off (and exit) when we hit the next *version*
# heading (`## [<digit>...]`). Crucially we do NOT treat any `## [` line as a
# boundary — a literal `## [foo]` inside a fenced code block in the section
# body must not truncate extraction.
section="$(awk -v target="## [$version]" '
  BEGIN { tlen = length(target); found = 0; printing = 0 }
  {
    # A "real" version heading must start with a digit after `## [`.
    fifth = substr($0, 5, 1)
    is_version_heading = (substr($0, 1, 4) == "## [" && fifth >= "0" && fifth <= "9")
    if (is_version_heading && printing) { exit }
    if (is_version_heading && !printing) {
      if (substr($0, 1, tlen) == target) {
        rest = substr($0, tlen + 1, 1)
        if (rest == "" || rest == " " || rest == "\t") {
          found = 1; printing = 1; print; next
        }
      }
    }
    if (printing) { print }
  }
  END { if (!found) { exit 1 } }
' "$changelog")" || {
  echo "error: no '## [$version]' section found in $changelog" >&2
  exit 1
}

if [[ -z "$section" ]]; then
  echo "error: no '## [$version]' section found in $changelog" >&2
  exit 1
fi

# Trim trailing blank lines AND trailing reference-link definitions
# (Keep a Changelog convention places `[anchor]: <url>` definitions in a
# footer at file bottom, outside any single section). When we extract the
# last section in the file, awk has no following `## [` to stop at, so the
# footer leaks in unless we strip it here.
printf '%s\n' "$section" | awk '
  { lines[NR] = $0 }
  END {
    last = NR
    while (last > 0) {
      l = lines[last]
      if (l ~ /^[[:space:]]*$/) { last--; continue }
      if (l ~ /^\[[^]]+\]:[[:space:]]/) { last--; continue }
      break
    }
    for (i = 1; i <= last; i++) print lines[i]
  }
'
