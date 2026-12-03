#!/usr/bin/env bash
# Tags one tested image digest in the primary registry and copies it to the mirror.
#
# Version and commit tags are immutable: an existing tag must already point at the
# same digest. A retry reuses the digest an earlier attempt published for this
# commit. Stable releases also move `latest`, unless a newer stable release owns it.
#
# Usage: publish-image.sh <manifest-output.json>
# Environment: PRIMARY_IMAGE, MIRROR_IMAGE, IMAGE_DIGEST, IMAGE_VERSION,
#              IMAGE_REVISION, IMAGE_CHANNEL (beta or latest)
set -euo pipefail

output=${1:?Expected the release manifest output path}
: "${PRIMARY_IMAGE:?}" "${MIRROR_IMAGE:?}" "${IMAGE_DIGEST:?}" "${IMAGE_VERSION:?}" "${IMAGE_REVISION:?}" "${IMAGE_CHANNEL:?}"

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
[[ "$IMAGE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "Expected an image digest"

# Prints the digest a reference points at, or nothing when it does not exist.
digest_of() {
  local result
  if result=$(docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}' 2>&1); then
    printf '%s' "$result"
  elif [[ "$result" == *": not found"* ]]; then
    return 0
  else
    echo "$result" >&2
    fail "Could not inspect $1"
  fi
}

label_of() {
  docker buildx imagetools inspect "$1" --format "{{index .Image.Config.Labels \"$2\"}}"
}

digest=$IMAGE_DIGEST
existing=$(digest_of "$PRIMARY_IMAGE:$IMAGE_VERSION")
if [[ -n "$existing" ]]; then
  [[ "$(label_of "$PRIMARY_IMAGE@$existing" org.opencontainers.image.revision)" == "$IMAGE_REVISION" ]] ||
    fail "$PRIMARY_IMAGE:$IMAGE_VERSION already belongs to another commit"
  echo "Reusing $existing, published earlier for this commit."
  digest=$existing
fi

source="$PRIMARY_IMAGE@$digest"
[[ "$(digest_of "$source")" == "$digest" ]] || fail "Missing source image $source"
[[ "$(label_of "$source" org.opencontainers.image.version)" == "$IMAGE_VERSION" ]] || fail "Version label differs on $source"
[[ "$(label_of "$source" org.opencontainers.image.revision)" == "$IMAGE_REVISION" ]] || fail "Revision label differs on $source"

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
      owner=$(label_of "$repository@$current" org.opencontainers.image.version)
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
