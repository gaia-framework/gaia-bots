# GAIA Bots

[![Bots CI on main](https://github.com/gaia-framework/gaia-bots/actions/workflows/main.yml/badge.svg?branch=main)](https://github.com/gaia-framework/gaia-bots/actions/workflows/main.yml) [![SonarQube Cloud Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=gaia-framework_gaia-bots&metric=alert_status)](https://sonarcloud.io/dashboard?id=gaia-framework_gaia-bots)

Discord, Slack and Telegram clients for [GAIA Framework](https://github.com/gaia-framework).
The bots connect chat platforms to a GAIA backend. GAIA runs the AI models, tools,
memory, Conversations and Runs. This repository handles platform connections,
commands, attachments, response delivery and Discord voice audio.

Each person links their platform account to an existing GAIA account. Every request
then runs as that GAIA user, with the same models, permissions and approval policies
they have in GAIA's own clients.

## Features

- **Chat from Discord, Slack and Telegram.** Direct messages, channel mentions,
  replies, Discord and Slack threads, and Telegram forum topics each map to their own
  GAIA Conversation.
- **Linked accounts, no shared credentials.** Users link their account through a
  short-lived claim URL. The bot exchanges a scoped Bot Service key for a short-lived
  session for each linked user, and never needs an admin token or a user's password.
- **Interactive replies.** Progress updates, a Stop button, private tool-approval
  prompts, model selection, context clearing and Open in GAIA links.
- **Attachments.** Images in Slack and Telegram, text files in Discord, and voice notes
  and audio files, which are transcribed by GAIA's speech-to-text provider.
- **Discord voice calls.** Real-time spoken conversations through GPT-Live-1.1, with
  interruptions and spoken tool approvals.
- **Scheduled delivery.** GAIA can deliver scheduled messages through an
  acknowledged WebSocket receiver for each platform.
- **Resilient streaming.** An interrupted response stream reconnects to the same Run
  without submitting the prompt again.

## How it works

```text
Discord / Slack / Telegram
          │  platform events, commands, attachments, voice
          ▼
      GAIA Bots ───── Bot Service key ─────► identity exchange, link tokens,
          │                                  scheduled-delivery receiver (/bot)
          │  delegated linked-user session
          ▼
   GAIA backend: Conversations, Runs, models, approvals, speech, GPT Live (/live)
```

The bots use the published [`@gaia-framework/node-sdk`](https://www.npmjs.com/package/@gaia-framework/node-sdk)
and [`@gaia-framework/core-sdk`](https://www.npmjs.com/package/@gaia-framework/core-sdk).
See [architecture](docs/architecture.md) for identity, conversation scopes and
delivery guarantees.

## Requirements

- A GAIA backend that supports external identity linking, delegated bot sessions,
  Conversations and Runs, and the `/bot` delivery receiver.
- A **Bot Service** key created in GAIA Admin. See
  [Bot Service setup](docs/configuration.md#backend-and-bot-service-setup).
- Credentials for each platform you enable. See [platform setup](docs/platforms.md).
- To run from source: Node.js 24 and Yarn 4.12.0, which is bundled in the repository.
- FFmpeg on `PATH` for Discord voice and the integration tests. The container image
  already includes it.

## Quick start with Docker

Release images are published to GitHub Container Registry and mirrored to Docker Hub:

| Registry | Image |
| --- | --- |
| GitHub Container Registry | `ghcr.io/gaia-framework/bots` |
| Docker Hub | `docker.io/gaiaframework/bots` |

New release tags support both `linux/amd64` and `linux/arm64`. Docker picks the native Linux image automatically on Apple silicon. Pin the image index digest from `image.json` to use the same reference on both platforms. Older releases retain their original architectures.

1. Save [`.env.example`](.env.example) as `.env`. Fill in the backend URL, the Bot
   Service key and the credentials of each platform you want, and set that platform's
   `*_ENABLED` flag to `true`.
2. Set `VERSION` to a [release tag](https://github.com/gaia-framework/gaia-bots/releases) without the leading `v` and run the pinned image.

   ```sh
   docker run --rm --env-file .env "ghcr.io/gaia-framework/bots:${VERSION:?Set VERSION to a release tag}"
   ```

Inside a container, `localhost` is the container itself. Set
`GAIA_FRAMEWORK_API_BASE_URL` to an address the container can reach, such as
`http://host.docker.internal:3001` on Docker Desktop. See [deployment](docs/deployment.md)
for image tags, Compose and networking.

## Run from source

```sh
git clone https://github.com/gaia-framework/gaia-bots.git
cd gaia-bots
corepack enable
cp .env.example .env    # PowerShell: Copy-Item .env.example .env
yarn install --immutable
yarn build
yarn test
yarn start
```

Without Corepack, run the bundled Yarn directly, for example
`node .yarn/releases/yarn-4.12.0.cjs install --immutable`.

Edit `.env` before `yarn start`, because every adapter is disabled in the example.
At startup, check that each enabled adapter starts and that
`[BotDelivery] Receiver connected` isn't followed by `Receiver authorization rejected`.
If it is, see [troubleshooting](docs/troubleshooting.md).

## First conversation

1. Send `!link` to the bot in a Discord or Slack direct message, or `/link` in a
   private Telegram chat.
2. Open the returned URL and confirm the link while signed in to GAIA.
3. Send a plain message to the bot, or use `!chat Hello` (`/chat Hello` in Telegram).

Use `!help` (`/help` in Telegram) to list commands. [Platform setup](docs/platforms.md)
describes every command, attachment type and Discord voice.

## Documentation

| Guide | Contents |
| --- | --- |
| [Configuration](docs/configuration.md) | Environment variables, Bot Service keys and backend requirements |
| [Platforms](docs/platforms.md) | Discord, Slack and Telegram setup, commands, attachments and voice |
| [Architecture](docs/architecture.md) | Identity, conversation scopes, response handling and scheduled delivery |
| [Deployment](docs/deployment.md) | Native processes, container images, Compose, upgrades and rollback |
| [Development](docs/development.md) | Source layout, conventions, diagnostics and dependency maintenance |
| [Tests](test/README.md) | Unit, integration and production-container test suites |
| [Releasing](docs/releasing.md) | Versioning, CI, release branches and image publishing |
| [Troubleshooting](docs/troubleshooting.md) | Startup, permissions, authentication, networking and audio problems |

## Contributing

Contributions are welcome. Read the [contribution guide](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described
in [SECURITY.md](SECURITY.md). Notable changes are listed in the [changelog](CHANGELOG.md).

## License

GAIA Bots is available under the [MIT License](LICENSE). Dependencies and the
container image's system packages keep their own licenses; see
[third-party notices](THIRD_PARTY_NOTICES.md).

## Trademarks

GAIA, GAIA Framework, and the associated names, logos, icons, and visual marks are trademarks of
the GAIA Framework project. The MIT License covers the code, not these marks.

Modified or derived bots should use their own names and branding and must not imply that they
are official GAIA Framework releases or endorsed by the project. For permission or questions,
contact [contact@gaiaframework.com](mailto:contact@gaiaframework.com).
