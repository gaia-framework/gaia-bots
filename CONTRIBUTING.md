# Contributing

Thanks for helping improve GAIA Bots. Bug reports, documentation fixes and code
changes are all welcome. Participation follows the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting issues

- **Bugs and feature requests:** open an [issue](https://github.com/gaia-framework/gaia-bots/issues/new/choose)
  using the matching template. Include the release or commit, the platform, and
  sanitized logs.
- **Problems in the GAIA backend, web apps or SDKs:** report them in the
  [GAIA Framework repository](https://github.com/gaia-framework/gaia-framework/issues).
- **Security vulnerabilities:** report them privately as described in
  [SECURITY.md](SECURITY.md), never in a public issue.

Remove tokens, claim URLs, platform IDs, message content and raw provider payloads
from anything you share.

## Development setup

You need Node.js 24 (see `.nvmrc`), FFmpeg on `PATH`, and Git. Yarn 4.12.0 is
bundled in the repository.

```sh
git clone https://github.com/<your-account>/gaia-bots.git
cd gaia-bots
corepack enable
yarn install --immutable
yarn build
yarn test
```

The tests don't need a backend or platform credentials. The
[development guide](docs/development.md) covers the source layout and conventions,
and the [test guide](test/README.md) describes each suite.

## Making a change

1. Fork the repository and create a branch from `develop`.
2. Keep the change focused on one problem. Avoid unrelated formatting.
3. Add or update tests for the behavior you changed, in the matching
   `test/unit/`, `test/integration/` or `test/acceptance/` component folder. Add
   regression tests when changing sessions, conversation scopes, output delivery or
   adapter lifecycle.
4. Update the relevant documentation, and add a line to the **Unreleased** section of
   [`CHANGELOG.md`](CHANGELOG.md) for user-visible changes.
5. Use Yarn to change dependencies, and let it update `yarn.lock`.
6. Run the checks below, then open a pull request against `develop`.

```sh
yarn build
yarn test
git diff --check
```

If you change the `Dockerfile`, production dependencies or audio handling, also run
the [production-container tests](test/README.md#production-container-acceptance-tests).

## Pull requests

Describe the problem, the resulting behavior and how you tested it; the pull request
template lists what to include. CI builds the code, runs the tests and checks the
container image for every pull request, including pull requests from forks. It uses
no secrets, so you don't need any platform credentials or tokens.

Changes that affect platform behavior may also need a manual check on real platforms.
Use your own test accounts, as described in
[testing against real platforms](docs/development.md#testing-against-real-platforms),
and mention what you checked. A maintainer reviews every pull request before it's
merged.

## Guidelines

- Write source and tests in TypeScript (`.ts`). The project is native ESM.
- Talk to GAIA through the published SDKs; don't copy backend code into this repository.
- Keep existing commands, configuration and API contracts working, or describe the
  breaking change in the pull request and the changelog.
- Never commit `.env` files, credentials, claim URLs, user identifiers, transcripts
  or raw provider logs.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
