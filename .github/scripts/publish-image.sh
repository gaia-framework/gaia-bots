#!/usr/bin/env bash
# Tags one tested image digest in the primary registry and copies it to the mirror.
#
# Version and commit tags are immutable: an existing tag must already point at the
# same digest. A retry reuses the digest an earlier attempt published for this
# commit. Stable releases also move `latest`, unless a newer stable release owns it.
#
# Usage: publish-image.sh <manifest-output.json> <tested-digest-directory>
# Environment: PRIMARY_IMAGE, MIRROR_IMAGE, IMAGE_VERSION,
#              IMAGE_REVISION, IMAGE_CHANNEL (beta or latest)
set -euo pipefail

output=${1:?Expected the release manifest output path}
tested=${2:?Expected the tested digest directory}
: "${PRIMARY_IMAGE:?}" "${MIRROR_IMAGE:?}" "${IMAGE_VERSION:?}" "${IMAGE_REVISION:?}" "${IMAGE_CHANNEL:?}"

semver='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
stable_pattern="^${semver}$"

fail() {
  echo "::error::$*" >&2
  exit 1
}

case "$IMAGE_CHANNEL" in
  latest) [[ "$IMAGE_VERSION" =~ $stable_pattern ]] || fail "Expected a stable version, got $IMAGE_VERSION" ;;
  beta) [[ "$IMAGE_VERSION" =~ ^${semver}-beta\.(0|[1-9][0-9]*)$ ]] || fail "Expected a beta version, got $IMAGE_VERSION" ;;
  *) fail "Unexpected channel $IMAGE_CHANNEL" ;;
esac
[[ "$IMAGE_REVISION" =~ ^[0-9a-f]{40}$ ]] || fail "Expected a full commit SHA"

# Prints the digest a reference points at, or nothing when it does not exist.
digest_of() {
  local reference=$1
  local result
  if result=$(docker buildx imagetools inspect "$reference" --format '{{.Manifest.Digest}}' 2>&1); then
    printf '%s' "$result"
  elif [[ "$result" == *": not found"* ]]; then
    return 0
  else
    echo "$result" >&2
    fail "Could not inspect $reference"
  fi
}

# Older latest tags have a single config. New releases must have both
# architectures, with matching labels, even when retrying a partial mirror.
image_configs() {
  local reference=$1
  docker buildx imagetools inspect "$reference" --format '{{json .Image}}'
}

version_of() {
  local reference=$1
  image_configs "$reference" | jq -er '
    (if .architecture then [.] else [.[]] end)
    | map(.config.Labels["org.opencontainers.image.version"]) | unique
    | select(length == 1) | .[0]'
}

verify_index() {
  local reference=$1
  image_configs "$reference" | jq -e --arg version "$IMAGE_VERSION" --arg revision "$IMAGE_REVISION" '
    [.[]] | (map(.architecture) | sort) == ["amd64", "arm64"] and
    all(.[]; .os == "linux" and
        .config.Labels["org.opencontainers.image.version"] == $version and
        .config.Labels["org.opencontainers.image.revision"] == $revision)' >/dev/null ||
    fail "Missing platform or mismatched version/revision on $reference"
}

sources=()
for arch in amd64 arm64; do
  child=$(<"$tested/$arch")
  [[ "$child" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "Invalid $arch digest"
  sources+=("$PRIMARY_IMAGE@$child")
done

digest=$(digest_of "$PRIMARY_IMAGE:$IMAGE_VERSION")
if [[ -n "$digest" ]]; then
  echo "Checking previously published $digest before reuse."
else
  # Strip the newline printed by --dry-run. Stage by digest only, so no
  # public tag moves until both registries pass the existing preflight.
  index=$(docker buildx imagetools create --dry-run "${sources[@]}")
  digest="sha256:$(printf '%s' "$index" | sha256sum | cut -d ' ' -f 1)"
  docker buildx imagetools create --tag "$PRIMARY_IMAGE@$digest" "${sources[@]}"
fi

source="$PRIMARY_IMAGE@$digest"
[[ "$(digest_of "$source")" == "$digest" ]] || fail "Missing source image $source"
verify_index "$source"

# Plan every tag in both registries before writing any of them.
immutable=()
pending=()
for repository in "$PRIMARY_IMAGE" "$MIRROR_IMAGE"; do
  for tag in "$IMAGE_VERSION" "$IMAGE_REVISION"; do
    target="$repository:$tag"
    immutable+=("$target")
    current=$(digest_of "$target")
    if [[ -z "$current" ]]; then
      pending+=("$target")
    elif [[ "$current" != "$digest" ]]; then
      fail "Conflicting immutable tag $target"
    fi
  done
done

aliases=()
latest_pending=()
newer_release=''
if [[ "$IMAGE_CHANNEL" == latest ]]; then
  for repository in "$PRIMARY_IMAGE" "$MIRROR_IMAGE"; do
    target="$repository:latest"
    aliases+=("$target")
    current=$(digest_of "$target")
    [[ "$current" == "$digest" ]] && continue
    if [[ -n "$current" ]]; then
      owner=$(version_of "$repository@$current")
      [[ "$owner" =~ $stable_pattern ]] || fail "$target points at an unverifiable version"
      [[ "$owner" != "$IMAGE_VERSION" ]] || fail "$target holds a different build of $IMAGE_VERSION"
      if [[ "$(printf '%s\n%s\n' "$owner" "$IMAGE_VERSION" | sort -V | tail -n 1)" == "$owner" ]]; then
        newer_release=$owner
      fi
    fi
    latest_pending+=("$target")
  done
fi

for target in ${pending[@]+"${pending[@]}"}; do
  docker buildx imagetools create --tag "$target" "$source"
done

published_latest=false
if [[ "$IMAGE_CHANNEL" == latest ]]; then
  if [[ -n "$newer_release" ]]; then
    echo "Leaving latest on $newer_release, which is newer than $IMAGE_VERSION."
  else
    for target in ${latest_pending[@]+"${latest_pending[@]}"}; do
      docker buildx imagetools create --tag "$target" "$source"
    done
    immutable+=("${aliases[@]}")
    published_latest=true
  fi
fi

for target in "${immutable[@]}"; do
  [[ "$(digest_of "$target")" == "$digest" ]] || fail "Digest verification failed for $target"
done

references=$(printf '    "%s",\n' "${immutable[@]}")
cat > "$output" <<EOF
{
  "version": "$IMAGE_VERSION",
  "revision": "$IMAGE_REVISION",
  "channel": "$IMAGE_CHANNEL",
  "digest": "$digest",
  "latest": $published_latest,
  "references": [
${references%,}
  ]
}
EOF
echo "Published $IMAGE_VERSION ($digest) to $PRIMARY_IMAGE and $MIRROR_IMAGE."
