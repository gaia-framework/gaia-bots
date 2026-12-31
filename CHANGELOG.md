# Changelog

All notable changes to GAIA Bots are recorded here. Versions follow
[Semantic Versioning](https://semver.org/).

## v1.18.0 - 2026-12-31

- Simplify how the bots recover interrupted runs and deliver replies in order. Discord code formatting and Slack message handling now use smaller, independently tested steps.
- Update ws to 8.23.4, Axios to 1.23.0 and SemVer to 7.8.6. Existing bot settings and linked accounts continue to work.

## v1.17.0 - 2026-12-23

- Update Core SDK to 2.28.0 and Node SDK to 2.15.0 for GAIA Framework 1.18.0. No changes to bot configuration or account linking are required.

## v1.16.0 - 2026-12-23

- Use Core SDK 2.27.0 and Node SDK 2.14.0 for GAIA Framework 1.17.0. Existing Discord, Slack and Telegram settings and linked accounts continue to work.
- Show CI and Sonar status in the README.

## v1.15.0 - 2026-12-22

- Update the Core SDK to 2.26.0 and the Node SDK to 2.13.4 for GAIA Framework 1.16.0. No changes to bot configuration or linked accounts are required.

## v1.14.0 - 2026-12-19

- Update the GAIA Core SDK to 2.25.0 and Node SDK to 2.13.3 for Framework 1.15.0. Existing bot settings and linked accounts continue to work.

## v1.13.0 - 2026-12-18

- Update the GAIA Core SDK to 2.24.0 and Node SDK to 2.13.2 for Framework 1.14.0. No changes to bot settings are required.

## v1.12.0 - 2026-12-17

- Update the GAIA Core SDK to 2.23.0 and the Node SDK to 2.13.1 for Framework 1.13.0. Existing bot configuration continues to work.

## v1.11.0 - 2026-12-16

- Update the GAIA Core SDK to 2.22.0 and the Node SDK to 2.13.0 for Framework 1.12.0.
- Simplify link parsing and source formatting, handle trailing slashes in Telegram API roots, and stabilize session timeout tests.

## v1.10.0 - 2026-12-15

- Update the GAIA Core SDK to 2.21.0 and the Node SDK to 2.12.0 for Framework 1.11.0.

## v1.9.0 - 2026-12-14

- Update the GAIA Core SDK to 2.20.0 and the Node SDK to 2.11.2 for Framework 1.10.0.
- Keep bot metadata readable by the non-root container user when building from a restricted checkout.
- New Bots container tags support Linux AMD64 and ARM64, including Apple silicon. Both platforms run the production acceptance suite before publication.

## v1.8.0 - 2026-12-12

- Update the Framework Core SDK to 2.19.0 and Node SDK to 2.11.1 for Framework 1.9.0. The SDKs include model attachment limits, resumable media uploads and Media Library video delivery options.

## v1.7.0 - 2026-12-11

- Updates the Framework Core SDK to 2.18.0 and the Node SDK to 2.11.0. The SDKs add Adaptive Identity contracts and ship with GAIA Framework 1.8.0.

## v1.6.0 - 2026-12-10

- Update the Discord, Slack, and Telegram bots to GAIA Core SDK 2.17.0 and Node SDK 2.10.2 from Framework 1.7.0.

## v1.5.0 - 2026-12-08

- Update the Discord, Slack, and Telegram bots to GAIA Core SDK 2.16.0 and Node SDK 2.10.1 from Framework 1.6.0.

## v1.4.0 - 2026-12-08

- Update the Discord, Slack, and Telegram bots to the verified public Framework SDK packages.

## v1.3.0 - 2026-12-06

- Update the Discord, Slack and Telegram applications to the published Core and Node SDKs from Framework 1.4.0.

## v1.2.0 - 2026-12-05

Use the stable GAIA Core and Node SDKs from Framework 1.3.0 for the Discord, Slack and Telegram applications.

After publication, GitHub Actions opens or reuses a pull request to bring the released commit back into develop. The caller pins the organization's shared workflow to a full commit SHA.

## v1.1.1 - 2026-12-05

- Update the GAIA Core SDK to 2.12.0 and the Node SDK to 2.8.2 for Framework 1.2.

## v1.1.0 - 2026-12-04

- Updated the GAIA Core SDK to 2.11.0 and the Node SDK to 2.8.1 for GAIA Framework 1.1.

## v1.0.0 - 2026-12-02

The first public release of GAIA Bots: Discord, Slack and Telegram clients for
GAIA Framework.

### Chat and accounts

- Chat with GAIA from Discord, Slack and Telegram direct messages, channel mentions and replies. Discord and Slack threads and Telegram forum topics each have their own GAIA Conversation.
- Link platform accounts to existing GAIA accounts through private, short-lived claim URLs. Requests run as the linked user through delegated sessions issued for a scoped Bot Service key.
- Interactive replies with throttled progress updates, a Stop button, private tool-approval prompts, Open in GAIA links and automatic reconnection to an interrupted Run without resubmitting the prompt.
- Model selection, context clearing and help commands on every platform, with Discord slash commands, Slack's `/gaia` command and Telegram's command menu.
- Configurable model for new conversations through `GAIA_BOTS_DEFAULT_MODEL`.

### Attachments and voice

- Image attachments in Slack and Telegram, and text-file commands in Discord, with bounded downloads that never expose platform tokens to GAIA.
- Transcription of Telegram voice notes and Discord, Slack and Telegram audio attachments through GAIA's speech-to-text provider.
- Discord voice calls through GPT-Live-1.1, with interruptions, spoken tool approvals, session recovery and a configurable voice (`DISCORD_VOICE`).

### Delivery and runtime

- Acknowledged scheduled delivery from GAIA over a WebSocket receiver per platform, with per-delivery acknowledgements and deduplication.
- Independent adapter startup, so one misconfigured platform doesn't stop the others.
- Native Node.js 24 ESM build, rotating log files and graceful shutdown.
- A non-root production container image with FFmpeg, published to `ghcr.io/gaia-framework/bots` and mirrored to `docker.io/gaiaframework/bots`.
- CI that builds, tests and checks the production image for every pull request, including from forks, and GitVersion-based releases with beta and stable images.
