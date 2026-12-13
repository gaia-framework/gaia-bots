# CI and releases

This guide is for maintainers. Contributors only need [CI](#continuous-integration):
every pull request, including one from a fork, is built and tested without secrets.

## Branches

The repository uses GitFlow:

| Branch | Purpose |
| --- | --- |
| `develop` | Integration branch. Pull requests target it. |
| `feature/*` | Optional branches for larger changes, merged into `develop`. |
| `release/X.Y.Z` | Prepares a release from `develop`. |
| `hotfix/X.Y.Z` | Prepares an urgent fix from `main`. |
| `main` | Released code. Each release is a merge commit tagged `vX.Y.Z`. |

## Continuous integration

The [CI workflow](../.github/workflows/main.yml) runs for pushes to `main`, `develop`
and `feature/*`, and for pull requests into `develop` or `main`:

1. Installs dependencies, builds, and runs the unit and integration tests.
2. Builds the container image and runs the
   [production-container tests](../test/README.md#production-container-acceptance-tests)
   with networking disabled.

CI has read-only permissions, uses no secrets and never logs into a registry, so pull
requests from forks run exactly the same checks. Keep pull request workflows on
`pull_request`; never switch them to `pull_request_target`, which would give pull
request code access to the repository's secrets.

## Versions

The [release workflow](../.github/workflows/release.yml) calculates versions with
[GitVersion](https://gitversion.net/) using [`GitVersion.yml`](../GitVersion.yml):

| Branch | Version | Published |
| --- | --- | --- |
| `develop` | `X.Y.Z-alpha.N` | Nothing |
| `release/X.Y.Z`, `hotfix/X.Y.Z` | `X.Y.Z-beta.N`, a new number for every commit | Beta image |
| `main`, after merging a release or hotfix branch | `X.Y.Z` | `vX.Y.Z` tag, GitHub Release, stable image and `latest` |

Before publishing, the workflow checks that the branch name, `package.json` and
GitVersion agree on `X.Y.Z`. For a stable release it also checks that the merge
commit's second parent is the reviewed branch head, so release pull requests must be
merged with a **merge commit**.

## Release process

1. Create `release/X.Y.Z` from `develop`, or `hotfix/X.Y.Z` from `main`. In one
   commit, set `version` in `package.json` to `X.Y.Z` and move the **Unreleased**
   notes in [`CHANGELOG.md`](../CHANGELOG.md) under a `## vX.Y.Z - YYYY-MM-DD`
   heading. A push whose branch name and `package.json` disagree fails the release
   check.
2. Push the branch. Each push publishes a beta image.
3. Open a pull request from the branch into `main`. Wait for CI, review the changes,
   and test the beta image with dedicated test credentials.
4. Merge with a merge commit. The release workflow verifies the version, publishes the
   stable image, creates the `vX.Y.Z` tag at the merge commit, and creates the GitHub
   Release with the changelog section and image references.
5. The workflow opens a sync PR into `develop` after the stable release. Approve its
   checks if prompted and merge with a merge commit to preserve the tag in history.

A pull request into `main` from any other branch doesn't release, and pushing a tag by
hand doesn't run the workflow. The application isn't published to npm; its root
package is private.

## Image publishing

Native AMD64 and ARM64 runners each build an image, stage it in GHCR by
digest and run the production-container suite. Once both pass, the publisher
assembles the tested digests into a single index, checks both configurations,
and applies the same tags and index digest in GHCR and Docker Hub.
Version and commit tags never move. A rerun reuses the digest an earlier attempt
published for the same commit. `latest` moves only forward to a newer stable version.

Publishing runs only in `gaia-framework/gaia-bots`, never in forks, and only while the
repository variable `PUBLISH_CONTAINERS` is `true`. The tag and GitHub Release are
created for merged release pull requests either way.

Publishing needs:

| Setting | Kind | Purpose |
| --- | --- | --- |
| `PUBLISH_CONTAINERS` | Variable | `true` enables publishing; `false` pauses it. |
| `DOCKERHUB_USERNAME` | Variable | Docker Hub account or organization that pushes the mirror. |
| `DOCKERHUB_TOKEN` | Secret | Docker Hub access token with read and write access to `gaiaframework/bots`. |

GHCR uses the workflow's `GITHUB_TOKEN`. The `bots` package in the `gaia-framework`
organization must be linked to this repository and its visibility set to public in
the package settings, which GitHub doesn't change when the repository's visibility
changes.

## Security reporting

Keep **Private vulnerability reporting** enabled in the repository's security
settings so that **Report a vulnerability** is available, as described in
[SECURITY.md](../SECURITY.md). Maintainers handling reports should watch the
repository's security alerts, review reports privately, and coordinate fixes and
advisories with the reporter. See GitHub's guide to
[configuring vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository).
