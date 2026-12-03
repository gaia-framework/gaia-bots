# Architecture

The backend owns GAIA users, authorization, providers, tools, memory, scheduling,
Conversations, and Runs. This repository owns platform connections, commands,
attachment handling, response delivery, and Discord audio conversion. It consumes
published SDKs rather than importing backend source.

## Identity and credentials

1. A platform user sends a command.
2. The adapter exchanges the platform identity using its scoped Bot Service key.
3. An unlinked user receives a link notice. The bot does not create a GAIA user.
4. For a linked identity, the backend returns a short-lived delegated user session.
5. Ordinary API calls execute as that GAIA user, with the Bot Service as actor.

`!link` (Telegram `/link` or `!link`) requests a short-lived claim URL. The user
opens it, signs into GAIA, and confirms the platform link. Discord `!unlink`
requests a confirmation URL; unlinking completes in GAIA Account Access. Slack
and Telegram have no unlink command in this repository. Slack claim URLs are only
returned in DMs and Telegram claim URLs only in private chats. Shared-chat link
commands direct the sender to a private chat without creating a claim token.

The service key has four capabilities: `bot:exchange-external-user`,
`bot:create-link-token`, `bot:create-unlink-token`, and `bot:receive-deliveries`.
It is used for those operations and the `/bot` receiver. Conversations, Runs,
models, image generation, transcription, and `/live` use delegated
user tokens. An authenticated operation returning 401 gets one session refresh;
concurrent refreshes for the same identity are shared.

Create and rotate Bot Service credentials through GAIA Admin. Replace the runtime
key and restart the bots after rotation. Keys are specific to a backend/database;
a valid key from another deployment cannot authenticate this one.

## Adapter startup

Telegram registers its delivery receiver only after a successful initial poll.
The polling phase has a 90-second startup deadline. Conflicts, rate limits and
temporary failures use the existing backoff, including Telegram's `retry_after`;
HTTP 401/403 fail startup immediately. A startup deadline or shutdown cancels the
pending poll and retry timer. Late identity or polling responses cannot register
a receiver after shutdown. A failed adapter is cleaned up while other adapters
can remain running.

## Conversation boundaries

Conversation lookup runs under the linked user's delegated session and uses
`source` plus `sourceConversationId`. The backend enforces user and Bot Service
ownership; a platform channel ID is not an authorization credential.

| Platform scope | `source` | `sourceConversationId` |
| --- | --- | --- |
| Discord text channel or DM | `discord` | Channel ID |
| Discord thread | `discord` | Thread ID, independent of the parent channel |
| Slack channel or DM | `slack` | Channel ID |
| Slack thread | `slack` | `<channel ID>:thread:<root thread_ts>` |
| Telegram chat | `telegram` | Numeric chat ID converted to a string |
| Telegram forum topic | `telegram` | `<chat ID>:topic:<message_thread_id>` |

Continuing the same scope reuses the conversation for that linked user. Discord
thread conversations have the title `Discord thread: <thread name>`. Sibling
threads and their parent use separate conversations. New messages do not copy
history between those conversations. Messages predating Slack thread isolation
remain in their original channel conversation. Cross-conversation recall, if
configured, is a backend feature subject to backend authorization.

All three adapters use the same GAIA session exchange for linked-user access.
Telegram has no additional user allowlist or administrator-notification list.
The sender identity, rather than the channel/chat identity, selects the delegated
user; linking is checked again for each incoming request.

Slack routes both `message` and `app_mention` events through the same command
handler. The adapter verifies the linked user before chat dispatch; link commands
remain available to unlinked users.

## Commands and response routing

`common/commands` defines command contracts, parses command text, and supplies the
shared control names and help text. It does not make backend requests. The platform
adapter checks the linked account and creates a `BotInteractionContext` containing
the delegated session, conversation reference, and a `BotResponder` bound to the
originating message or interaction.

Shared controls run through `BotInteractionService`. For example, `!models` calls
`ModelService.getModels()` and `ConversationService.findConversationBySource()`;
those services use the injected `GaiaFrameworkClient` to fetch the catalog and
current conversation. `!model <id>` validates the catalog entry and updates the
conversation through `ConversationService`. Clearing context uses the same service
after button confirmation and an active-Run check. Stop calls the GAIA SDK's
`runs.cancelRun()` through the interaction service's authenticated request helper.
`AuthService` supplies the linked user's delegated token for these backend calls.

The response returns through the context's responder. `DiscordResponder` uses
Discord.js, `SlackResponder` uses Slack's WebClient, and `TelegramResponder` uses
the Telegram polling client's API. Each responder retains its original recipient
and channel, thread, or topic. `replyPrivate()` sends command/control notices,
`post()` creates an editable progress message, and `deliver()` sends chat output.
Commands that return ordinary output through a platform dispatcher still use
their existing mediator; shared interactive controls use the responder directly.

## Interactive output

Chat executes a Conversation-bound Run. All three adapters listen to backend
SSE events and send the final response; Discord `--poll` selects Run polling and
`--provider-stream` requests provider streaming. Receiving backend deltas does not
mean that every delta is posted to the platform.

Completed Discord message chat includes text and image URLs in both SSE and polling
mode, including when a completed Run is recovered after an interrupted stream.

A stream ending without a terminal event is not completion. The bot checks the
same Run: completed Runs load their canonical result; cancelled and failed Runs
retain their respective outcomes. `BotInteractionService` makes one additional
listening attempt for an interrupted active Run, starting after the saved recovery
cursor. If that stream also closes, the bot checks the saved state and reports any
remaining interruption with an Open in GAIA link. It never creates another Run.
Each stream listener and the polling window are bounded to ten minutes.
Chat-service state and result reads allow ten seconds; interaction-service
snapshot and result requests use the ordinary 30-second backend deadline. A
failed result fetch reports known completion and directs the user to GAIA instead
of suggesting that they submit the prompt again.

`BotInteractionService` owns user-bound controls, canonical result delivery, and
automatic stream reattachment. `BotControlRegistry` stores opaque callback IDs tied
to the provider, external identity, canonical GAIA user, and originating scope. Every click performs
a fresh linked-user exchange before claiming an action. Delegated backend requests
also verify that the Run belongs to the user's conversation in that scope. A private
continuation can act on the original public scope only for that same linked user.

Approval events and `waiting_for_approval` produce a public notice without action
details. Private approval panels show the backend's summary and display arguments;
raw tool arguments and hidden reasoning are excluded. Approve/Reject reload the
pending approval and check its ID before submitting the decision. Oversized panels
and requests with missing or collapsed display arguments offer only Reject and
Open in GAIA. A bot decision resumes listening to the same
Run after the durable recovery cursor. Decisions made in GAIA should be followed
in that client; there is no manual recovery command in the bots. Backend approval
policy and user permissions remain authoritative.

`BotProgress` serializes status edits and coalesces pending tool updates at
2.5-second intervals. A failed status edit does not abandon a Run or prevent final
delivery. Output delivery is marked as sending before the platform call; an
uncertain send is not retried. Tracking is process-local and limited to
500 idle Runs; active listeners are retained until they finish. A receiver restart
does not replay earlier output. This is not a durable exactly-once guarantee.
Received assistant output remains on the tracked Run across listener failures;
event cursors prevent overlapping recovery snapshots from duplicating text.
Stop remains available while backend state is unknown. If Stop overlaps a final
status edit, the watcher follows up after that edit unless it already handled
the terminal outcome.
Callback IDs expire after six hours and are limited to 2,000 entries. Commands
obtain fresh controls.

Discord and Telegram mediators normalize flat text/image content and older command
envelopes. They preserve item order and omit reasoning content. Discord interactive
text is split at 1,800 UTF-16 code units; Telegram uses 4,096. Splitting preserves
surrogate pairs and input whitespace, but a boundary can occur inside a word and
the platform may trim whitespace when accepting a message.

Discord and Telegram typing indicators run independently of command processing.
A failed indicator is logged at debug level; a slow or unavailable indicator does
not block chat, text attachments or audio transcription.

Discord guild text replies use native reply references with notifications disabled.
DM text goes to the invoking user. Images are sent as embeds; legacy slash command
results use interaction follow-ups and interactive chat uses the invoking channel.
Discord guild replies, embeds, slash follow-ups, and
scheduled messages disable mention parsing. Slack replies use the originating
`thread_ts` when one is present. Interactive Slack text is split into chunks of at
most 4,000 UTF-16 code units, preserving all text and surrogate pairs. Partial-send
failures and platform truncation warnings report incomplete delivery without
creating another Run.

If Discord or Telegram cannot confirm delivery of an interactive response, including
a failure after earlier chunks or separate text/image items were accepted, the bot
asks the user to check the conversation in GAIA before retrying. It does not replay
the command. Discord slash commands keep this notice in their original private
status reply. A failed notice is logged without repeated send attempts.

## Image attachments

Telegram selects the highest-resolution photo variant whose declared size fits
the limit. It downloads that variant locally and submits a JPEG data URL to GAIA;
the Telegram token-bearing download URL is never placed in Run content. Photos
without size metadata are still subject to the actual downloaded-byte limit.

Slack downloads private image files with its bot token and submits data URLs using
the file MIME type. It accepts at most four images per message and downloads them
in order. Both adapters allow at most 10 MiB per image and a 30-second deadline per
download, including body reads. A failed, empty, oversized, or timed-out download
rejects the request with a bounded notice; Slack does not silently run the prompt
without a failed image. Other Slack file types are ignored.

## Voice-message input

Telegram voice notes and supported audio attachments, and Slack audio attachments,
use `AudioTranscriptionService`. It downloads bounded bytes, then uploads a `File`
through the published SpeechClient using the linked user's delegated token. Slack
downloads use its bot token; Telegram download URLs contain its bot token. Neither
credential nor URL is included in Run input. The resulting prompt contains the
caption and transcript. Each file has a 25 MiB streamed-byte limit, a 30-second
download deadline, and a 120-second transcription deadline. Slack accepts at most
four audio files in one message. Failed transcription rejects the request instead
of running a prompt with missing audio.

## Scheduled delivery

Each started adapter opens a WebSocket receiver at the backend origin:

| Adapter | Socket |
| --- | --- |
| Discord | `/bot?platform=discord_bot` |
| Slack | `/bot?platform=slack_bot` |
| Telegram | `/bot?platform=telegram_bot` |

These socket paths do not include `GAIA_FRAMEWORK_API_BASE_PATH`. HTTPS origins use
WSS. Authentication is the scoped Bot Service key in the Authorization header.
This receiver handles scheduled text, not ordinary API calls or general events.

Incoming frames are versioned and bounded to 64 KiB. An invocation ID correlates
one request/response; `payload.deliveryId` identifies the send attempt across
retries. Success is acknowledged only after all platform sends succeed. Discord
scheduled text splits at 2,000 UTF-16 code units and Telegram at 4,096.

- Known transient failures before any send return retryable `not_sent`.
- Permanent failures before sending return non-retryable `not_sent`.
- Uncertain failures, including a failed later chunk after earlier acceptance,
  return non-retryable `unknown`; the backend records an uncertain outcome instead
  of automatically resending a possibly delivered message.

The client shares concurrent work and caches completed/permanent/unknown outcomes
by platform and delivery ID. The cache is in memory, limited to 1,000 entries and
ten minutes; it is not a durable exactly-once guarantee. Retryable `not_sent`
outcomes are not cached. Backend persistence and receiver ownership provide the
other half of the delivery protocol. Run one process per platform credential for
normal operation, and coordinate any overlapping deployment explicitly.

## Discord voice

The adapter uses the linked caller's delegated token to fetch `GET /voice/models`
under the configured API prefix. It selects the configured `openai:gpt-live-1.1` entry
and opens GAIA's `/live` WebSocket for the current conversation. The Live SDK sends
`voice.session.configure` and waits for `voice.session.ready` before sending audio.

The adapter subscribes to the initiating Discord member's audio stream. It decodes
Discord Opus to 24 kHz mono PCM and uses the Live SDK to frame it for GAIA. In the
other direction, the bot filters sustained quiet PCM before resampling and encoding
replies as Opus. This lets Discord clear the speaking indicator between replies.
A short lead-in and tail preserve quiet syllables and pauses.
A playback-clear event discards queued output when the caller interrupts.
DAVE encryption is supplied by `@snazzah/davey`.

The backend handles tool delegation, corrections and spoken approval. On a recoverable
socket disconnect, the adapter resumes the same session and conversation. Ending the
call releases the Discord connection, audio pipelines and Live socket.

See [Discord voice](platforms.md#discord-voice) for setup and usage.
