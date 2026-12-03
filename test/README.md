# Tests

Write all source and tests as `.ts` files. Tests use Node's built-in runner. Group
durable checks by component within the appropriate suite; keep shared fixtures
with the tests that own them.

```text
test/
  unit/
    commands/   Explicit command tokens and implicit chat input
    discord/    Conversation references and message/response addressing
    factories/  Mediator selection and dependency bindings
    interactive/ User-bound controls, native payloads, links, and throttled edits
    services/   Sessions, identity links, conversations, delivery, and Run failures
    slack/      Conversation and reply threading
    telegram/   Polling failure classification, backoff, and warning summaries
  integration/
    delivery/   Scheduled transport and interactive platform delivery
    discord/    Run output, attachment dispatch, slash acknowledgement/auth, voice, and real codecs
    interactive/ SDK-backed approvals, Stop/reconnection, model/context controls, callbacks, and voice-message dispatch
    runtime/    Adapter startup, dependency injection, and native ESM imports
    services/   SDK-backed Runs, outcomes, HTTP deadlines, transcription, and bounded downloads
    slack/      Mention/DM command dispatch, delegated SDK calls, threads, and files
    telegram/   Linked-account access, photo isolation, and real polling lifecycle
  acceptance/
    audio/      Production FFmpeg, WASM Opus, and native DAVE
    bots/       Production dependency graph and adapter construction
    container/  Non-root user, dependency/credential exclusions, and writable logs
```

## Unit and integration tests

Run from the repository root with Node.js 24 and Yarn 4.12.0:

```sh
yarn test
yarn test:unit
yarn test:integration
```

`yarn test` compiles once, then runs both unit and integration suites. Each focused
command also compiles first. Compilation clears the ignored `build-tests/` output
before emitting tests so moved or removed tests cannot run from stale output.
Discovery searches each suite recursively, including nested component folders.
Place new tests beside the component they exercise; add another domain folder when
it gives related tests a clear home, rather than creating a folder for each case.

Unit tests cover isolated routing, payloads, session rules, failure mapping, and
service contracts with mocked SDK/fetch boundaries. Integration tests exercise
collaborating handlers/commands, the actual SDK and platform libraries, local HTTP
and WebSocket fixtures, the DI graph, FFmpeg, and real WASM Opus streams. Install
FFmpeg on `PATH` for the integration suite.

Slack dispatch tests use the real bot callbacks, handlers, commands, GAIA services,
and published SDK with a local HTTP fixture. They replace Bolt's transport rather
than opening a Socket Mode receiver. Fixtures live beside that suite under
`test/integration/slack/fixtures/`. Telegram account-access tests use registered
message callbacks, real handlers/commands, and SDK calls against a local GAIA HTTP
fixture; only Telegram transport is replaced. They cover linked/unlinked users,
private claim URLs, removed links, failed exchanges, and rejection before image downloads.
Shared-chat link regressions assert that no token request is made. Discord slash
tests run the real discord.js REST methods against a local HTTP fixture, including
a session exchange taking longer than three seconds, private failures, public
authorized follow-ups, and status cleanup.

Both suites are provider-free. They require no running GAIA backend, platform
credentials, external network access, or paid AI provider.

## Production-container acceptance tests

Build the candidate image, then run the acceptance suite:

Docker must be running with Linux containers enabled. These tests do not start platform receivers or a GAIA backend.

```sh
docker build -t gaia-bots:test .
yarn test:acceptance
```

The image defaults to `gaia-bots:test`. Set `GAIA_BOTS_TEST_IMAGE` to an
existing image tag to test another candidate. For example, in PowerShell:

```powershell
$env:GAIA_BOTS_TEST_IMAGE = 'gaia-bots:candidate'
yarn test:acceptance
Remove-Item Env:GAIA_BOTS_TEST_IMAGE
```

This command first compiles and type-checks the source and all test suites using
`tsconfig.test.json`. It then mounts `test/acceptance/` read-only into the image and
runs all nested `*.test.ts` files with `node --test`. Node 24's
[built-in type stripping](https://nodejs.org/docs/latest-v24.x/api/typescript.html#type-stripping)
runs these tests without a compiler or loader in the production image.
Use erasable TypeScript syntax in acceptance tests; Node does not apply tsconfig
transforms at runtime. Imports of source types must use `import type` or
`typeof import(...)`, while runtime imports load the image's compiled `build/`
modules. This keeps the checks tied to the packaged production code and dependencies.
The container has networking disabled and uses synthetic settings.

`yarn test` also type-checks acceptance files, but runs only unit/integration cases.
CI performs that check in the build job before the image job runs acceptance.

Named cases check the non-root user, production-only dependencies, absence of
credential files, writable logs, the MIT notice, FFmpeg resampling, mono/stereo WASM encode/decode and 24 kHz Discord Live input,
native DAVE initialization, and construction of all three adapters. Adapter
construction is not a login or platform delivery test. CI runs these
nine tests after building the image and before registry publication. Log size
rotation belongs to the host integration suite, where it uses an isolated temporary
directory rather than rebuilding the image to exercise logger policy.

## Testing with real platforms

Container acceptance doesn't cover real platform permissions, gateway events,
slash-command delivery, backend or provider readiness, or microphones and speakers.
For changes that affect those, follow the manual checks in
[testing against real platforms](../docs/development.md#testing-against-real-platforms)
with dedicated test accounts, and say in the pull request what you checked. Keep real
credentials and user data out of committed tests and fixtures.

## When to run each suite

Run `yarn build` and `yarn test` before pushing code changes. Run container
acceptance locally when changing the Dockerfile, production dependencies, packaging,
or audio runtime; it requires Docker and a freshly built candidate. CI runs the
container suite for every PR and requires it before publishing an image. A local
Git pre-push hook is not required: contributors can run ordinary checks without
Docker, while CI remains the gate for the final artifact. Live platform checks
stay opt-in and use dedicated accounts.
