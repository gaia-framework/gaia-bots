#!/usr/bin/env bash
# Calculates and verifies the release version for an exact commit.
#
# Beta:   release-version.sh release/X.Y.Z <branch-sha>
# Stable: release-version.sh release/X.Y.Z <branch-sha> <merge-sha>
#
# The branch name, package.json and GitVersion must agree on X.Y.Z. A stable merge
# must have the reviewed branch head as its second parent. Writes version, channel
# and tag to GITHUB_OUTPUT when it is set.
set -euo pipefail

branch=${1:?Expected release/X.Y.Z or hotfix/X.Y.Z}
revision=${2:?Expected the release branch commit}
merge=${3:-}
gitversion=${GITVERSION:-dotnet-gitversion}
semver='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'

fail() {
  echo "::error::$*" >&2
  exit 1
}

[[ "$branch" =~ ^(release|hotfix)/(${semver})$ ]] || fail "Expected release/X.Y.Z or hotfix/X.Y.Z, got $branch"
expected=${BASH_REMATCH[2]}
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || fail "Expected a full commit SHA for the branch"
[[ -z "$merge" || "$merge" =~ ^[0-9a-f]{40}$ ]] || fail "Expected a full commit SHA for the merge"

package_version() {
  local commit=$1
  git show "$commit:package.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).version))'
}

# Point a local branch at the exact commit and name it explicitly. Without --branch,
# GitVersion takes the branch from CI variables, which name main or the PR merge ref
# when a pull request closes. Without --no-normalize, it resets local branches to
# their remote tips in CI, moving main away from the merge being released.
calculate() {
  local name=$1 sha=$2 result
  git switch --quiet --force-create "$name" "$sha"
  result=$("$gitversion" --config GitVersion.yml --no-cache --no-normalize --telemetry-opt-out \
    --branch "$name" --format '{Sha} {BranchName} {SemVer} {MajorMinorPatch}')
  read -r evaluated_sha evaluated_branch calculated_semver calculated_base <<< "$result"
  [[ "$evaluated_sha" == "$sha" && "$evaluated_branch" == "$name" ]] ||
    fail "GitVersion evaluated $evaluated_branch at $evaluated_sha instead of $name at $sha"
}

[[ "$(package_version "$revision")" == "$expected" ]] || fail "package.json on $branch must have version $expected"

calculate "$branch" "$revision"
[[ "$calculated_base" == "$expected" ]] || fail "GitVersion calculated $calculated_semver on $branch"
[[ "$calculated_semver" =~ ^${expected//./\\.}-beta\.(0|[1-9][0-9]*)$ ]] || fail "Expected a beta version, got $calculated_semver"

if [[ -n "$merge" ]]; then
  [[ "$(git rev-parse "$merge^2")" == "$revision" ]] || fail "The merge must have the reviewed release head as its second parent"
  [[ "$(package_version "$merge")" == "$expected" ]] || fail "package.json on main must have version $expected"
  calculate main "$merge"
  [[ "$calculated_semver" == "$expected" ]] || fail "GitVersion calculated $calculated_semver on main, expected $expected"
  version=$expected
  channel=latest
else
  version=$calculated_semver
  channel=beta
fi

echo "Verified $version ($channel) at ${merge:-$revision}."
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  {
    echo "version=$version"
    echo "channel=$channel"
    echo "tag=v$expected"
  } >> "$GITHUB_OUTPUT"
fi
