#!/usr/bin/env bash
# Prints GitHub Release notes: the version's CHANGELOG.md section, followed by the
# published image references when an image manifest exists.
#
# Usage: release-notes.sh <X.Y.Z> [image.json]
set -euo pipefail

version=${1:?Expected the release version}
manifest=${2:-}

notes=$(awk -v heading="## v$version" '
  index($0, heading) == 1 && (length($0) == length(heading) || substr($0, length(heading) + 1, 1) == " ") { found = 1; next }
  found && /^## / { exit }
  found { print }
' CHANGELOG.md)

if [[ -z "${notes//[[:space:]]/}" ]]; then
  echo "::error::CHANGELOG.md has no notes under '## v$version'" >&2
  exit 1
fi
printf '%s\n' "$notes" | sed -e '/./,$!d'

if [[ -n "$manifest" && -f "$manifest" ]]; then
  node -e '
    const image = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const lines = image.references.filter(reference => reference.endsWith(":" + image.version));
    console.log("\n### Container images\n");
    for (const reference of lines) console.log("- `" + reference + "`");
    console.log("\nDigest: `" + image.digest + "`");
  ' "$manifest"
fi
