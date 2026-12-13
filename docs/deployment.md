# Deployment and upgrades

The bot process needs a reachable GAIA backend and credentials for each enabled
platform. It doesn't run the backend itself. Configure the
[environment variables](configuration.md) and [platform permissions](platforms.md)
before starting it.

Run one process per platform credential. Telegram allows only one poller per token,
and GAIA expects one delivery receiver per platform credential.

## Native process

Follow [Run from source](../README.md#run-from-source): run `yarn install --immutable`,
`yarn build` and `yarn test`, then `yarn start` with the intended adapters enabled.
Use a process manager to restart the bot on failure. Stop it with SIGTERM so it
disconnects its delivery receivers and platform clients cleanly.

## Container images

Each new release publishes a single image index for `linux/amd64` and
`linux/arm64` to GitHub Container Registry and mirrors the same digest to Docker Hub.
Docker selects the matching architecture automatically. Older tags remain
unchanged. Check available platforms with `docker buildx imagetools inspect <image>:<version>`.

| Registry | Image |
| --- | --- |
| GitHub Container Registry | `ghcr.io/gaia-framework/bots` |
| Docker Hub | `docker.io/gaiaframework/bots` |

| Tag | Meaning |
| --- | --- |
| `X.Y.Z` | A stable release. Never moves. |
| `X.Y.Z-beta.N` | A release candidate built from a `release/X.Y.Z` or `hotfix/X.Y.Z` branch. Never moves. |
| 40-character commit SHA | The exact source commit of a stable or beta image. Never moves. |
| `latest` | The newest stable release. |

Set `VERSION` to the release you verified and record the index digest for rollback.

```sh
docker pull "ghcr.io/gaia-framework/bots:${VERSION:?Set VERSION to a release tag}"
docker run --rm --env-file .env "ghcr.io/gaia-framework/bots:${VERSION:?Set VERSION to a release tag}"
```

Images carry `org.opencontainers.image.version` and `org.opencontainers.image.revision`
labels, and each [GitHub Release](https://github.com/gaia-framework/gaia-bots/releases)
lists its image references and digest.

The image contains compiled JavaScript, production dependencies and FFmpeg. It runs
as the unprivileged `node` user (UID 1000), with a writable `/app/logs` directory.
Neither the build nor the image contains credentials: pass them at runtime through
the environment or your platform's secret store, never as build arguments.

### Build your own image

```sh
docker build -t gaia-bots:local .
docker run --rm --env-file .env gaia-bots:local
```

To check a locally built image with the production-container tests, see the
[test guide](../test/README.md#production-container-acceptance-tests).

### Networking

Inside a container, `localhost` refers to that container. Set
`GAIA_FRAMEWORK_API_BASE_URL` to `http://host.docker.internal:3001` for a backend on
a Docker Desktop host, or to a network alias such as `http://backend:3001` when the
backend runs in a shared Docker network. Keep the API prefix in
`GAIA_FRAMEWORK_API_BASE_PATH`.

### Logs

The bot logs to stdout and to files under `/app/logs`. Each file rotates daily or at
20 MiB and is kept for 14 days. A bind-mounted `/app/logs` directory must be writable
by UID 1000. Configure stdout retention in your logging platform.

## Docker Compose

[`docker-compose.yml`](../docker-compose.yml) builds the image locally as
`gaia-bots:local` and joins an existing external network named `gaia-network`. Attach
the backend to that network with the `backend` alias, or set
`GAIA_FRAMEWORK_API_BASE_URL` in `.env` to another reachable address. Compose uses
`http://backend:3001` when the variable is unset.

```sh
docker network create gaia-network   # once, if the network doesn't exist
docker compose up --build -d
docker compose logs -f bots
```

To run a published release instead of a local build, replace the service's `build`
section with `image: "ghcr.io/gaia-framework/bots:${VERSION:?Set VERSION to a release tag}"`. `docker compose down` stops
and removes the bot container; it leaves the external network and the backend alone.
Avoid printing the expanded configuration (`docker compose config`) where logs could
capture your credentials.

## Upgrades

1. Record the current image digest or source commit, the backend it targets and the
   enabled adapters.
2. Read the [changelog](../CHANGELOG.md) for configuration changes and backend
   requirements.
3. Stop the running bot before starting the new version with the same platform
   credentials. Two processes sharing a Telegram token or delivery receiver conflict.
4. Start the new version and check that every enabled adapter starts and its delivery
   receiver connects. Treat partial startup warnings as failures to investigate, even
   if the process keeps running.
5. Send a message from a linked account and check the reply, threads, attachments and,
   if you use it, Discord voice.

## Rollback

Stop the new version and start the previously recorded image digest or commit with
its matching configuration. The bots keep no database of their own, so a rollback
needs no data migration. Conversations and Runs remain in GAIA; don't change backend
data as part of a bot rollback.
