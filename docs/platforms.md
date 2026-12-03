# Platform setup and commands

Create a scoped Bot Service in GAIA Admin and link each test platform account to
its canonical GAIA user. `!link` or `/link` creates a short-lived claim URL to open
in GAIA; the bot never needs an Admin token or a user's password.

## Shared chat controls

Discord and Slack accept the following `!` commands. Telegram accepts `/` or `!`
and `/command@botname`. Discord also registers matching application slash commands;
Slack supports `/gaia <command>` after the app setup below. Commands and buttons
require a linked GAIA account.

| Command | Purpose |
| --- | --- |
| `!help` | Show this platform's chat, account-linking, and command guide. |
| `!models`, `!model` | Show the current model and every available model ID in private, split messages. |
| `!model <id>` | Select an available model by its exact backend model ID. |
| `!clear` | Ask for confirmation before clearing conversation context. Stop active Runs first. |
| `!stop`, `!cancel` | Request cancellation of the latest Run here. |
| `!open` | Open the current conversation in GAIA when `GAIA_WEB_BASE_URL` is configured. |

Every chat posts one status message with a Stop button and, when configured,
an Open in GAIA link. Tool
events update that message with a generic progress notice; edits are coalesced at
2.5-second intervals. The final answer is delivered separately, and the status
message changes to the final state. Polling mode shows lifecycle status without
individual tool-event updates.

When a polled Run is cancelled, the bot retrieves its saved result once. Available
output is delivered with **Generation stopped — partial response.** If GAIA has
no saved output, the bot shows only **Generation stopped.** A result lookup failure
keeps the Run cancelled and points to its conversation in GAIA; it never
resubmits the prompt. Open in GAIA requires `GAIA_WEB_BASE_URL`.

Client polling and provider streaming are independent. Without provider streaming,
cancellation before the provider returns usually leaves no partial text to retrieve.
Advanced transport options and manual Run diagnostics are documented in
[development](development.md#manual-run-diagnostics).

If a response stream closes while the request is still active, the bot reconnects
once after the backend's saved event cursor. It continues listening to the same Run;
it does not repeat the prompt. A second interruption produces a short notice with
the conversation link. Stop remains available while the Run is active. A failed or
possibly partial platform send is not retried, because some output may already be
visible.

Stopping a streamed Run, including after a reconnection or approval decision,
also delivers available partial output. The bot prefers the saved result and falls
back to its recovery snapshot or saved prefix plus subsequent stream text. Each
tracked response is delivered at most once by that receiver.

Approval summaries and the backend's display arguments appear only in a private
reply: Discord ephemeral replies or DMs, Slack ephemeral replies or DMs, and
Telegram private messages. In a shared chat, click **Review approval privately**.
Start a private conversation with the Telegram bot first and allow Discord DMs.
Long requests and requests with missing or collapsed display arguments require
review in GAIA; the bot offers Reject but does not offer Approve for incomplete
details. Each button click rechecks account linking,
the requesting user, and the conversation before acting. Approving continues the
same Run. Open in GAIA still requires sign-in and backend authorization.

Controls expire after six hours or a bot restart; use a command to get current
controls. Delivery tracking is held in a bounded process-local cache. A process
restart does not automatically replay earlier responses or resume old requests;
open the conversation in GAIA to read their saved output. Ordinary Stop commands
and buttons don't need a Run ID; `!status`, `!stop <runId>` and `!cancel <runId>`
are available for [diagnostics](development.md#manual-run-diagnostics).

## Discord

Create an application/bot in the [Discord Developer Portal](https://discord.com/developers/applications).
Enable [Message Content Intent](https://docs.discord.com/developers/events/gateway#message-content-intent), and install it with the `bot` and `applications.commands`
scopes. Grant View Channels, Read Message History, Send Messages, Send Messages in
Threads, and Embed Links in the channels it should use. Grant Connect and Speak for
voice. Restrict channel access to the intended audience instead of granting Administrator.

Set `DISCORD_BOT_TOKEN` and `DISCORD_BOT_ENABLED=true`. Startup waits for the gateway
and reconciles the application's global slash commands to `/chat`, `/image`, and the
shared controls above, removing any others. Don't share this application with another
program that manages its global command list.

| Command | Purpose |
| --- | --- |
| `!link`, `!unlink` | Create a GAIA linking or unlink-confirmation URL. |
| `!chat <message>`, `/chat message:<message>` | Chat through the linked user's Conversation and Run. `!chat --help` explains ordinary usage. |
| `!image <prompt>`, `/image prompt:<prompt>` | Generate an image using the linked user's backend configuration. |
| `!join`, `!leave` | Start or end a GPT Live call from your voice channel. GAIA listens to the linked member who started the call. |

In a direct message, send plain text to chat with GAIA. In server channels and
group DMs, mention the bot, use a supported `!` command, or reply to a bot message,
including with reply pings disabled. Plain mentions such as `@bot Hello` and plain
replies to the bot are treated as chat; `!chat Hello` remains supported. Each thread has its own
Conversation; history is not copied between the parent channel and its threads.
AI text cannot notify users
through mention markup, and split replies preserve their original attribution.
Create and manage assistants in GAIA's own interface.

Multiline prompts and code indentation are preserved. Slash commands receive an
immediate private status acknowledgement before GAIA authentication. Unlinked or
failed exchanges edit that private notice; authorized results use normal public
follow-ups. The temporary private status is removed after command handling.

### Discord attachments

In server channels and group DMs, the message must address the bot with a `!`
command, a mention, or a direct reply to one of its messages. A command inside an
attachment alone does not address a server message. Direct messages are accepted
without a prefix or mention, and still require a linked account. For example:

- Send `!chat Summarize this` with `notes.txt`; its contents are appended to the command.
- Send `@bot` with a text file beginning `!chat Summarize the following: ...`.
- Send `@bot` with a WAV file to transcribe and summarize it.

The text-file handler requires every attachment to have a `.txt` filename and reads
only the first file. A command in the message takes precedence over one in the file.
Text downloads are limited to 1 MiB and a total of 30 seconds.

The audio handler requires every attachment to be WAV, MP3, or MP4. It transcribes
them in order through GAIA's `POST /audio/speech/stt/recognize` REST route, then
runs `!chat Summarize transcription: ...` in the current conversation. Each file
must be nonempty and at most 25 MiB, with a 30-second download deadline and a
120-second deadline per transcription request. A single session refresh can repeat
an unauthorized transcription request; the backend may enforce lower upload limits.

Filename matching is case-insensitive. Mixed text/audio/image attachment sets do
not use either file handler. The backend selects transcription and AI providers.

### Discord voice

Enable GPT-Live-1.1 in [backend configuration](configuration.md), install FFmpeg on the
bot host, and grant the bot Connect and Speak in the intended server voice channel.

1. Link your Discord account to GAIA, then join a server voice channel. Everyone in
   that channel can hear GAIA's replies, including tool results.
2. Send `!join` in an accessible text channel or thread and wait for the ready message.
3. Speak normally. GAIA receives audio only from the Discord account that started the
   call. If GAIA asks permission to run a tool, that member can approve or decline aloud.
4. Send `!leave` to end your call. Leaving or moving out of the voice channel also ends it.

The bot uses the voice advertised as the model default unless the operator sets
`DISCORD_VOICE`. The chat command `!model` selects the conversation's text model.
See [architecture](architecture.md#discord-voice) for audio formats and session recovery.

## Slack

Create a [Slack application](https://api.slack.com/apps), enable Socket Mode, and
create an app-level token with [`connections:write`](https://docs.slack.dev/reference/scopes/connections.write/).
Add bot OAuth scopes `chat:write`, `im:history`, and `users:read`, then subscribe to
the [`message.im`](https://docs.slack.dev/reference/events/message.im/) bot event.
Enable sending messages in [App Home's Messages tab](https://docs.slack.dev/surfaces/app-home/).
Install/reinstall the app after scope changes. Set `SLACK_BOT_OAUTH_TOKEN` to the bot
token, `SLACK_APP_TOKEN` to the app-level token, and `SLACK_BOT_ENABLED=true`.

Enable **Interactivity & Shortcuts → Interactivity** for the buttons. Socket Mode
delivers these callbacks over the existing WebSocket, so no public Request URL is
needed. For native command discovery, add a `/gaia` command under **Slash Commands**
with usage hint `help | models | model <id> | clear | stop | open`,
add the `commands` bot OAuth scope, and reinstall the app. See Slack's
[Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) and
[slash command setup](https://docs.slack.dev/interactivity/implementing-slash-commands/).
Use `@GAIA !status` or another `!` command inside a thread to target that thread's
conversation; Slack slash commands do not carry a thread timestamp.

### Installing an app that also links GAIA accounts

GAIA account linking uses Slack OpenID scopes (`openid`, `profile`, `email`). Keep
that authorization flow separate from bot installation. Slack rejects an install
request that mixes those identity scopes with app scopes as **Invalid permissions
requested**. See [Slack's OAuth scope rules](https://docs.slack.dev/authentication/installing-with-oauth/).

If the same Slack app serves both purposes, the dashboard's reinstall link can
include both sets of scopes. Copy that generated reinstall URL and remove its
`user_scope` query parameter for the bot installation. Keep its client ID, workspace,
bot scopes and install redirect parameters intact, then review the consent screen
before approving. The bot consumes the **Bot User OAuth Token**, not the User OAuth
Token. Keep the shared app's OpenID scopes and GAIA redirect URLs configured for
account linking; do not revoke working tokens to fix this scope conflict.

Long Slack chat responses split into messages of at most 4,000 UTF-16 code units,
preserving Unicode surrogate pairs and the original reply thread. If delivery stops
after a chunk is accepted, the bot directs the user to the GAIA conversation rather
than replaying the Run.

In a DM, send `!link` to link your account, then plain text or `!chat <message>` to
chat. The parser removes `!chat` only when that command token is present. Replies
and errors retain the originating `thread_ts`. For image attachments, add
[`files:read`](https://docs.slack.dev/reference/scopes/files.read/) so the bot token
can download the private file. Send at most four images per message, each at most
10 MiB. Each download must complete within 30 seconds; a failed image rejects the
request rather than sending an incomplete prompt to GAIA.

The same `files:read` scope allows audio input. Send an OGG/Opus, MP3, MP4, WAV or
WebM audio attachment, optionally with a caption. Attachment-only messages are
supported. At most four audio files are transcribed in order per message, each
limited to 25 MiB, a 30-second download, and a 120-second backend transcription.
The bot sends the caption and transcripts to chat, retaining the original thread;
it does not send Slack's private file URL or bot token as Run input. Backend upload
and provider limits can be lower.

For channel mentions, also add `app_mentions:read`, subscribe to the
[`app_mention`](https://docs.slack.dev/reference/events/app_mention/) bot event,
reinstall after scope changes, and invite the app to the channel. Send `!link` in a
direct message to the bot, complete the link in GAIA, then use `@GAIA <message>` or
`@GAIA !chat <message>` in the channel. The mention is stripped before command dispatch. A linked account is still required for chat; linking itself is available
before that check. In channels, `@GAIA !link` only asks the user to open a DM;
claim URLs are never posted to the channel. Threaded mentions use their root
`thread_ts` for both the GAIA conversation and the platform reply.

## Telegram

Create a bot with [BotFather](https://core.telegram.org/bots/tutorial#obtain-your-bot-token),
set `TELEGRAM_API_KEY` and `TELEGRAM_BOT_ENABLED=true`. Send `/link`, open the claim
URL, and confirm the link while signed into your GAIA account. Group and channel
`/link` commands only direct the sender to a private chat; they do not create a
token or post a claim URL. Linked identities are managed in GAIA Account Access.

Supported commands include `/link`, `/chat <message>`, `/image <prompt>`, and the
shared controls above. Startup registers them in the native command menu. `!` aliases
and `/command@botname` forms are accepted. Unlinked senders receive a linking
notice before chat or photo processing; `/link` remains available to start linking.
Each normal message rechecks the GAIA identity, including after unlinking.
In groups, Telegram privacy settings determine which
messages the bot receives. Interactive replies split at 4096 UTF-16 code units,
preserving Unicode surrogate pairs and send order.
Plain text also chats with GAIA, and photo messages use the caption as the prompt.
For photos, the bot downloads one suitable resolution locally, with a 10 MiB limit
and 30-second download deadline. Only image bytes are forwarded to GAIA; Telegram's
token-bearing file URL is not included in the Run.

Voice notes and supported audio attachments are downloaded and transcribed through
GAIA with the linked user's session. The caption, when present, accompanies the
transcript. OGG/Opus, MP3, MP4, WAV and WebM are accepted; each file is limited to
25 MiB, a 30-second download, and a 120-second transcription request. Telegram's
file API or the backend may enforce a lower limit. Only audio bytes go to the
transcription API, and only the transcript goes into the Run.

Only one process may long-poll a given bot token. Remove any webhook before using
polling and stop a duplicate poller deliberately. Construction performs no network
requests; startup checks the bot identity and waits for the first explicit poll.

Polling retries use increasing delays from one second to one minute. Conflicts and
invalid/forbidden credentials wait at least 30 seconds; Telegram's `retry_after`
is honored for rate limits, including values longer than one minute. Repeated
failures of the same category produce at most one warning per minute, followed by
one recovery message after a successful poll. Logs contain bounded error codes and
counts, without request URLs, raw Telegram descriptions, or tokens. Startup still
fails if its first poll fails; the process startup policy handles that adapter.
The bot does not remove a configured webhook automatically.
