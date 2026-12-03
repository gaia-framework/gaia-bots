# Development

Use Node.js 24 (the exact version is pinned in `.nvmrc`), Yarn 4.12.0 and FFmpeg on
`PATH`. Run commands from the repository root. If Corepack isn't available, run the
bundled Yarn as `node .yarn/releases/yarn-4.12.0.cjs <command>`.

```sh
corepack enable
yarn install --immutable
yarn build
yarn test
```

| Command | What it does |
| --- | --- |
| `yarn build` | Compiles `src/` to `build/` with TypeScript. |
| `yarn start` | Runs the compiled bot from `build/index.js` using `.env`. |
| `yarn dev` | Builds once, then starts. It doesn't watch for changes. |
| `yarn test` | Compiles the source and tests to `build-tests/`, then runs the unit and integration suites. |
| `yarn test:unit`, `yarn test:integration` | Runs one suite. |
| `yarn test:acceptance` | Runs the production-container suite against a built image. |

The tests don't need a `.env` file, a running backend, platform credentials or a paid
AI provider. The [test guide](../test/README.md) describes each suite. To run the bot
itself, follow [Run from source](../README.md#run-from-source).

## Source layout

| Path | Contents |
| --- | --- |
| `src/index.ts`, `src/main.ts` | Process entry point, startup and shutdown. |
| `src/config/` | Environment parsing and validation for each adapter. |
| `src/bots/` | Discord, Slack and Telegram adapters: platform clients, commands, routing, responders and lifecycle. `ConfiguredBot` validates and starts each enabled adapter on its own, so one bad configuration doesn't stop the others. |
| `src/common/commands/` | Command contracts, parsing, shared control names and help text. |
| `src/common/handlers/` | Message and interaction handler contracts shared by the adapters. |
| `src/common/interactive/` | Platform-neutral views, user-bound controls, conversation links, audio input helpers and serialized status edits. Each platform's `interactions/` folder renders them with native buttons. |
| `src/common/mediator/` | Output transport interface and normalization of Run content. Hidden reasoning is never treated as public text. |
| `src/services/` | Linked-user sessions, Conversations and Runs, delivery acknowledgements, speech transcription and other GAIA clients. |
| `src/di/`, `src/factories/` | Inversify container, binding identifiers and output-mediator selection. |
| `src/types/` | Shared bot interfaces. |
| `test/unit/`, `test/integration/`, `test/acceptance/` | Test suites, grouped by component. |

See [architecture](architecture.md) for identity, conversation scopes, response
handling and delivery contracts. Talk to GAIA through the published SDKs rather than
importing backend source.

## Conventions

- Source and tests are TypeScript (`.ts`). Don't add `.js`, `.mjs` or `.mts` source files.
- The project is native ESM. Relative imports end in `.js`, and directory imports
  name `index.js`. Decorator metadata stays enabled for Inversify.
- `moduleResolution: Bundler` accepts the published SDK declarations without changing
  the emitted code. An integration test imports the emitted modules under Node.
- The compiler rejects unused imports, fields and parameters.
- Put new checks in the test suites rather than in standalone scripts.
- Never log credentials, claim URLs, message content or raw provider payloads.

## Manual Run diagnostics

The help text and native menus show chat and conversation controls. These manual
commands are also available for investigating a particular Run:

```text
!status [runId]
!stop [runId]
!cancel [runId]
```

Use `/` instead of `!` in Telegram, or `/gaia status [runId]` in Slack. Without an ID,
they target the latest Run in the current conversation.

Discord message chat also accepts transport options:

```text
!chat --poll <message>
!chat --provider-stream <message>
!chat --poll --provider-stream <message>
```

`--poll` reads the Run's status instead of listening to the backend's server-sent
events. `--provider-stream` asks GAIA to stream the provider's output; the bot still
posts the final answer rather than every token. Options are recognized only before
the prompt. Use `!chat -- --help` to send text that begins with an option-like word.

## Testing against real platforms

The automated suites replace the platform transports with local fixtures. Before
releasing changes to platform behavior, test them with dedicated platform accounts
and bots linked to a test GAIA user:

- Check the backend's `/health` and `/health/ready` endpoints, then start only the
  adapters you're testing.
- Send a message, an attachment, a long response, and a message in a thread or topic.
- Check model selection, clearing context, Stop during an active Run, a private
  approval (approve and reject), and the Open in GAIA link.
- Send a Telegram voice note and a Slack audio file, and check the transcripts in GAIA.
  Slack buttons and `/gaia` need Interactivity and the slash command configured.
- For Discord voice, `!join` a voice channel, interrupt a spoken reply, try a tool
  that needs approval, and `!leave`.

Only one process can poll a Telegram token at a time, so don't share bot credentials
with another running instance. Mention in your pull request which of these checks you
ran; the automated suites don't cover real platform permissions or audio devices.

## Known limitations

- One `DiscordVoiceManagerService` owns the active voice connection, so concurrent
  voice calls across servers aren't supported.
- Delivery deduplication and interactive controls are held in bounded in-memory
  caches, so they don't survive a restart. See
  [architecture](architecture.md#scheduled-delivery).

## Dependency maintenance

Use Yarn to change dependencies so `package.json` and `yarn.lock` stay in sync, and
let Yarn write the lockfile. TypeScript is held at its current version, and
`@types/node` stays on major 24 to match the runtime. A Yarn resolution keeps
transitive Node types on 24 as well, because Slack declares a broad `>=20` range.
Don't force incompatible transitive versions with resolutions.

[Dependabot](../.github/dependabot.yml) checks npm packages and GitHub Actions weekly
and opens pull requests against `develop`. Compatible runtime and development updates
are grouped separately; major upgrades get their own pull requests. GitHub Actions are
pinned to full commit SHAs with the release in a comment, and Dependabot updates both.

Notes on specific dependencies:

- **Telegram** uses the `node-telegram-bot-api` v2 `Api` transport. The application
  owns polling, readiness, backoff and shutdown in `TelegramPollingClient`. Transport
  retries are disabled, because scheduled-delivery retries belong to GAIA's
  acknowledgement protocol and an uncertain send must not be repeated.
- **`@types/express`** stays as a development dependency because Slack Bolt requires
  it as a peer, even though this project doesn't import Express.
- **`undici`** stays as a direct dependency because Slack Socket Mode needs a
  compatible version at runtime.
- Yarn reports upstream peer-dependency warnings for Bolt, Inversify and the optional
  DAVE WASI fallback. They don't affect the Linux runtime, which the container suite
  exercises.

To review production advisories, run:

```sh
yarn npm audit --recursive --environment production
```
