# Troubleshooting

| Symptom | Check |
| --- | --- |
| `yarn` or `corepack` not found | Use Node 24 and the checked-in executable: `node .yarn/releases/yarn-4.12.0.cjs <command>`. |
| Dependency install reports package-not-found errors | Check that the `@gaia-framework` versions in `package.json` exist on npm and that no local `.npmrc` or Yarn setting points the scope at another registry. No token is needed. |
| No bots enabled | Flags must be exactly `true`. The example intentionally disables every adapter. |
| Startup reports adapter failures | Check the named adapter's required fields and platform permissions. Working adapters remain running; total enabled-adapter failure exits nonzero. |
| Backend unreachable from Docker | Replace host `localhost` with `host.docker.internal` on Docker Desktop or a backend network alias; check the external `gaia-network` and API prefix. |
| Discord login succeeds but startup fails | Application-command registration must complete too. Verify bot/application credentials, installation, and command permissions. |
| Bot ignores Discord message | Plain text is accepted in a direct message with the bot. In a server channel or group DM, use a supported `!` command, mention, or reply; enable Message Content Intent and grant channel/thread access. A command only inside a file does not address a server message. Bot-authored messages are ignored. |
| Telegram polling fails with 409 | Another process is polling the token or a webhook is configured. Initial polling retries with backoff for up to 90 seconds before startup fails. Coordinate shutdown/removal if the conflict persists; do not keep launching more pollers. |
| Bot says the platform account is not linked | Send Discord/Slack `!link` or Telegram `/link`, open the claim URL, and confirm while signed into the intended GAIA account. Check linked identities in Account Access on the same backend used by the bot. Telegram has no separate allowlist. |
| `Receiver connected` is followed by `Receiver authorization rejected` | The WebSocket opened, but GAIA rejected delivery authorization. Check that `GAIA_FRAMEWORK_API_KEY` is an active scoped Bot Service key for this backend, the service is active, and the key includes `bot:receive-deliveries`. Replace or rotate the key in GAIA Admin and restart the bot after updating its runtime secret. Account linking cannot repair the service credential. |
| Slack install reports `Invalid permissions requested` | Keep Sign in with Slack scopes separate from bot installation. A shared app's generated reinstall URL may combine them; use the [bot-only install flow](platforms.md#installing-an-app-that-also-links-gaia-accounts). |
| Slack DMs absent | Verify Socket Mode, `message.im`, OAuth scopes, App Home's Messages tab, and app installation. Use `!link`, then explicit `!chat`. |
| Slack channel mention gets no reply | Check `app_mentions:read`, the `app_mention` subscription, channel membership, and app reinstallation after scope changes. Use `@GAIA !chat <message>` and complete account linking. |
| First chat fails because the model is unavailable | Set `GAIA_BOTS_DEFAULT_MODEL` to a model available in your backend (default: `openai/gpt-5.6-terra`); use `!models` (`/models` in Telegram) or `!model <id>` to change the current conversation. |
| Text attachment rejected | Use a `.txt` file at most 1 MiB, a supported command in the message or file, and a download that completes within 30 seconds. |
| Audio attachment rejected | Each file must download within 30 seconds and fit 25 MiB. Discord accepts WAV/MP3/MP4; Telegram and Slack also accept OGG/Opus and WebM. Slack accepts at most four audio files. Check `files:read` for Slack and backend speech configuration; each transcription has a 120-second deadline. |
| Link command in a shared chat returns no URL | Request Slack `!link` in a DM or Telegram `/link` in a private chat with the bot. Shared chats receive instructions only; claim tokens must stay private. |
| Discord voice is silent | Wait for the ready message and speak from the Discord account that started the call. Check Connect/Speak permissions, FFmpeg, the linked user's GPT-Live-1.1 catalog entry and the backend's WebSocket audio setting. If recovery ends the call, start a new one with `!join`. |
| Response stream interrupted | The bot reconnects once to the existing Run. If it still cannot finish delivery, open the conversation in GAIA before sending the prompt again. |
| Stop request is unconfirmed | A lost or timed-out response does not prove cancellation failed. Use the retained Status button to check the existing Run, or open its conversation in GAIA. Do not resend the prompt. |
| Generation stopped, but the saved response could not be loaded | Cancellation is confirmed. Open the conversation in GAIA for retained output; do not resend the prompt. A non-streaming provider request cancelled before it returned may have no partial text. |
| Run waiting for approval | Click Review approval privately, then inspect the summary before Approve/Reject. Oversized requests must be approved in GAIA; follow the response there afterward. |
| Slack buttons do nothing or `/gaia` is missing | Enable Interactivity in the Slack app, register `/gaia` under Slash Commands, add its `commands` scope, and reinstall. Socket Mode needs no public Request URL. Existing `!` controls still work for command dispatch. |
| Private controls cannot be delivered | Start the Telegram bot in a private chat first, or allow Discord DMs from the bot. Slack shared-channel controls use ephemeral replies. |
| Control expired | Use a command to obtain fresh controls. Buttons expire after six hours, after a restart, or when their bounded cache entry is evicted. |
| Image rejected or download timed out | Slack accepts at most four images per message. Each Slack image or selected Telegram photo must fit 10 MiB and finish downloading within 30 seconds. Retry with a smaller image. |
| Runtime log write error in Docker | A mounted `/app/logs` must be writable by UID 1000; avoid root-owned host directories. |

Authentication diagnostics deliberately contain codes rather than credential values.
`bot_authentication_rejected` / HTTP 401 means the Bot Service credential was rejected:
verify its backend/database, active status, and rotation. HTTP 403 indicates missing
Bot Service authorization/capabilities. HTTP 404 can indicate a wrong API prefix or
an incompatible backend. Rate limits and backend/server failures have separate codes.
User linking cannot repair an invalid service key.

A short-lived delegated-token 401 causes one deduplicated re-exchange. Never solve
authentication by substituting Admin credentials. The `/live` socket needs the
delegated user token; the scoped Bot Service key is intentionally rejected there.

Logs are under `logs/` and on stdout. Share only the timestamp, adapter, sanitized
code, and relevant version/commit. Remove credentials, platform IDs, message content,
claim URLs, and raw backend/provider payloads before sharing diagnostic material.
