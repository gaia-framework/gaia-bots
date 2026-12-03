# Configuration

Copy `.env.example` to `.env` in the repository root. Environment variables already
set in the process take precedence over the file. Enable an adapter by setting its
flag to exactly `true`; other values leave it disabled.

## Backend and Bot Service setup

1. Start GAIA and confirm its API origin and prefix. With the example settings,
   REST requests use `http://localhost:3001/api/v1`. The `/bot` and `/live`
   WebSocket routes use the origin without that prefix.
2. Sign into GAIA Admin for that backend and open **API Keys**. Select
   **Create Bot Service**, enter a service name, and complete the credential action
   verification required by that backend. Copy the key from **API Key Created**;
   its value is shown only once. Set `GAIA_FRAMEWORK_API_KEY` in the bot's `.env`
   or deployment secret store to that value. Use the Bot Service creation flow,
   which supplies the fixed bot capabilities listed below. An Admin login,
   passkey, action-verification token, or personal API key is not the bot's runtime
   credential.
3. Configure at least one [platform](platforms.md), start the bot, and link a
   platform account to a GAIA user using the returned claim URL.

Use an origin without a trailing slash and an API prefix without a trailing slash;
the SDK endpoint is formed by concatenating the two values. For Docker, choose an
origin reachable inside the container before starting it.

Create the key in the same GAIA deployment the bot will call. A key from a local
backend cannot authenticate against a separate production database. Keep the Bot
Service active, and restart the bot after replacing or rotating its runtime key.
Platform credentials such as `DISCORD_BOT_TOKEN` authenticate the platform client;
they are separate from the GAIA Bot Service key.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `GAIA_FRAMEWORK_API_BASE_URL` | Backend origin reachable from the bot process, e.g. `http://localhost:3001`. Required for enabled adapters. No embedded credentials, query, or fragment. |
| `GAIA_FRAMEWORK_API_BASE_PATH` | Backend API prefix; the example sets `/api/v1`, but the code defaults to empty. May be empty for APIs served at the origin; otherwise starts with `/` and contains no query or fragment. |
| `GAIA_FRAMEWORK_API_KEY` | Active scoped Bot Service key created in GAIA Admin. Required for enabled adapters. |
| `GAIA_WEB_BASE_URL` | Optional web-client base URL, e.g. `https://gaia.example`. Enables Open in GAIA conversation links. This is the user-accessible frontend, which can differ from the bot's API origin. Only HTTP(S) URLs without embedded credentials are accepted; missing or invalid values omit the links. |
| `GAIA_BOTS_DEFAULT_MODEL` | Model for newly created conversations. Defaults to `openai/gpt-5.6-terra`; must be available in the backend. |
| `DISCORD_BOT_ENABLED` | Enable Discord. Default example: `false`. |
| `DISCORD_VOICE` | Optional voice ID for Discord calls, for example `halo`. Leave empty to use the default voice advertised by GAIA for GPT-Live-1.1. |
| `DISCORD_BOT_TOKEN` | Discord application bot token; required when Discord is enabled. |
| `SLACK_BOT_ENABLED` | Enable Slack Socket Mode. Default example: `false`. |
| `SLACK_BOT_OAUTH_TOKEN` | Slack bot OAuth token; required when Slack is enabled. |
| `SLACK_APP_TOKEN` | Slack app token with Socket Mode access; required when Slack is enabled. |
| `TELEGRAM_BOT_ENABLED` | Enable Telegram long polling. Default example: `false`. |
| `TELEGRAM_API_KEY` | BotFather-issued token; required when Telegram is enabled. |

Validation runs separately for each enabled adapter before it is constructed.
A failed adapter is cleaned up; startup reports the number started and failed.
If every enabled adapter fails, the process exits with failure. All adapters disabled is supported
and produces a warning; it does not prove a usable bot deployment.

## Linked-account access

Discord, Slack, and Telegram check each sender's platform identity with GAIA before
processing chat or attachments. An unlinked sender receives instructions to link
their account; a failed exchange does not grant access. Complete the link while
signed into GAIA, and manage linked identities in GAIA Account Access. Link commands
remain available before linking and only request a claim URL.

GAIA account linking is the only access control: there is no separate bot-local
allowlist. Restrict who can reach the bot through the platform itself, for example
with channel permissions. Discord ignores messages from bots, and Telegram ignores
messages without a sender identity and messages sent by bots.

## Backend compatibility and feature configuration

The backend must support external identity linking/session exchanges, durable
Conversations and Runs, and acknowledged `/bot` delivery sockets. See
[`package.json`](../package.json) for the SDK ranges and [`yarn.lock`](../yarn.lock)
for the installed versions.
Audio attachments require backend speech-to-text configuration. For Discord voice calls,
enable GPT Live on the backend (`GPT_LIVE_ENABLED=true`), configure its OpenAI credentials,
and allow WebSocket audio. Verify that the linked user's voice catalog includes a configured
`openai:gpt-live-1.1`. Grant the Discord bot Connect and Speak in the intended voice channel.
Image commands require backend image-generation configuration.

New conversations use `GAIA_BOTS_DEFAULT_MODEL`, falling back to
`openai/gpt-5.6-terra` when the setting is empty or absent. Choose a model available
in your backend. `!models` (Telegram `/models`) opens the complete model list and `!model <id>`
changes the current conversation's model. Existing conversations retain their model.

Interactive controls use the published Runs approval, recovery, cancellation, and
result APIs. The backend must expose those routes to delegated user sessions. Chat
approval is available only when the backend pauses a Run for an approval checkpoint;
the bot does not introduce a separate approval policy. Telegram and Slack audio
input requires a configured speech-to-text provider and the platform's file access.

The Bot Service key carries `bot:exchange-external-user`, `bot:create-link-token`,
`bot:create-unlink-token`, and `bot:receive-deliveries`. Use it only for those routes;
delegated linked-user tokens authorize ordinary APIs. Session exchange has a
30-second deadline covering both the request and response body. A timeout fails
the current operation; a later request can retry the exchange. Keys belong to a particular
backend/database. Rotate obsolete credentials rather than adding Admin privileges.

Never commit local environment files. Host `localhost` works for a native process;
inside Docker it refers to the bot container. See [deployment](deployment.md) for
container networking and [troubleshooting](troubleshooting.md) for authentication errors.

## Package registry

The GAIA SDKs (`@gaia-framework/core-sdk` and `@gaia-framework/node-sdk`) are public
npm packages, so installing dependencies needs no registry token. The checked-in
`.yarnrc.yml` selects the bundled Yarn release and `node-modules` linking.

## Backend request deadlines

Model and assistant requests, conversation operations, link/unlink token creation,
Run submission and Run cancellation have a 30-second deadline per request. Image
generation allows ten minutes. These deadlines cover response body reads and abort
the HTTP request when they expire. They do not automatically replay timed-out requests.

A Run submission timeout does not prove the backend rejected the Run. The bot asks
the user to check the conversation in GAIA before retrying. Once a Run ID is known,
each stream listener and the polling window allow ten minutes. An interrupted
active stream gets one additional listener after the saved event cursor. The
chat-service state and result reads allow ten seconds; interaction-service recovery
snapshot and result requests use the ordinary 30-second backend deadline. Aborting
an HTTP request does not cancel backend work.

Slack ordinary chat does not require profile lookup access. Private `!link` requests
fetch a display name when available and use `Slack User` if the lookup fails. The
sender's Slack ID and GAIA account linking determine access in either case.
