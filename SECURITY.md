# Security

## Reporting a vulnerability

Report suspected vulnerabilities in this repository privately to the project
maintainers. Use **Report a vulnerability** on the repository's
[Security advisories page](https://github.com/gaia-framework/gaia-bots/security/advisories).
Reports submitted there are private and can be discussed with the maintainers
before a fix or advisory is published.

If that button is unavailable, open an [issue](https://github.com/gaia-framework/gaia-bots/issues)
asking for a private security contact. Do not include vulnerability details,
exploit instructions, credentials, claim URLs, or user data in that public request.
Ordinary bugs and setup questions can be reported in public issues.

Include the following in the private report:

- The affected release tag or commit and relevant deployment details.
- A minimal reproduction using synthetic data, or the code path you suspect is vulnerable.
- The observed or suspected impact and any known workaround.

Keep vulnerability details private while the report is assessed and a fix or
public advisory is coordinated. Test only systems and accounts you are authorized
to use.

## Supported versions

Security fixes are made in the latest release. There is no long-term support for
older versions, so upgrade to the latest release to receive fixes. Include the exact
version in the report so the affected code can be identified.

## Credentials and dependencies

Bot Service credentials must remain scoped to the fixed bot capabilities. Normal
GAIA API calls use short-lived linked-user sessions. Do not substitute an Admin or
personal key, bypass account linking, or log raw authentication/provider payloads.
Revoke or rotate exposed credentials in the system that issued them.

Dependabot checks dependencies weekly; see
[dependency maintenance](docs/development.md#dependency-maintenance). An audit
finding in an installed dependency doesn't by itself mean the application is
exploitable, but reports of a reachable vulnerability are welcome.
