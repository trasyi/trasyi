# Contributing

[English](CONTRIBUTING.en.md) | [日本語](CONTRIBUTING.md)

Trasyi is a personal, single-owner tool. Contributions are welcome
but the design premise stays: one owner, one node, one line, family
share view. Features that need multi-tenancy, public sign-up, or
horizontal scaling are out of scope (see DESIGN.md).

## Development

```sh
bun install
bun run verify          # typecheck, tests, boundaries, public-repo scan,
                        # parity harness, web build
bun run verify:android  # Android logic tests, lint, debug APK
                        # (needs JDK 17+ and Android SDK; see apps/android/README.en.md)
```

## Rules that keep the repo publishable

- No secrets, tokens, keystores, personal hostnames/endpoints, or
  real location data in code, tests, fixtures, or commit messages.
  `bun run check-public` scans the tree; CI also scans history.
- Safe defaults: anything that shares location, fetches external
  data, or opens a network surface is opt-in and off by default.
- Raw coordinates are owner-only. Any change touching share/sync
  payloads must keep the parity privacy assertions green.
- External data sources: respect their terms (docs/data-sources.md).
  Live fetching stays opt-in; do not add redistribution of fetched
  data.
- Commits: English Conventional Commits, GPG-signed.

## Pull requests

Keep changes small, describe the behavior change and how you verified
it (test counts, verify output). Update docs/PARITY.md when behavior
intentionally diverges from the previous implementation.

## Versioning

- Semantic Versioning. Tags are GPG-signed and named `vX.Y.Z` only.
- Record changes under `## [Unreleased]` in `CHANGELOG.md`; on release,
  rename that section to `## [X.Y.Z] - YYYY-MM-DD`.
- Keep every version mention (package definition, README, in-app display,
  tests) in sync with the tag. Never tag a version whose mentions are stale.
- Releases are created from the tag by `.github/workflows/release.yml`,
  which verifies that the tag matches the version definition and that the
  CHANGELOG section exists. Release notes come from that section and state
  whether the version is deployed / verified on real devices.

## Issues and pull requests

- Create one issue per small topic. Split large work into small topics,
  open an issue for each, and link the child issues from the parent issue,
  which keeps only the overall picture.
- As work progresses, add memo comments to the issue at each milestone:
  progress, decisions and their reasons, verification results, and
  remaining work. Before closing an issue, comment the outcome (commits,
  tests/CI, anything unverified) so the issue alone tells the story.
- Use the issue templates (bug report / feature request / task).
  Labels: type `bug` / `enhancement` / `task` / `documentation`,
  priority `priority: high` / `priority: low`,
  state `blocked` / `needs decision`.
- Keep pull requests small and scoped to one issue; link it with
  `Closes #<number>`. Write verification results in the pull request
  and merge only with CI green.
- Commit messages are in English
  [Conventional Commits](https://www.conventionalcommits.org/) format
  and commits are GPG-signed.
- Never write secrets or personal information in issues or pull
  requests; mask them first.
