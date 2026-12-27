# Trasyi

[English](README.md) | [日本語](README.ja.md)

Transit Real-time Awareness System Yielding Information — a personal,
single-owner transit hub: riding state, GPS, and arrival estimation for
one railway line (Takasaki Line, 19 stations), served to the owner
(Android + web dashboard) and, opt-in, to family through a read-only
share view.

This is a ground-up rewrite: Stage 1 hub + web + shared contracts,
Stage 2 Android client (Kotlin + Compose + Gradle) consuming the
contract in [docs/CLIENT_CONTRACT.md](docs/CLIENT_CONTRACT.md).
Design rationale: [DESIGN.md](DESIGN.md). Parity status against the
previous implementation: [docs/PARITY.md](docs/PARITY.md).

> **Disclaimer.** Trasyi is an unofficial personal/family tool. It is
> not affiliated with JR East, Yahoo Japan, ODPT, or any railway
> operator, and it is not an official source of train information.
> Estimates, positions, and delay figures can be wrong or stale; never
> rely on them for safety-critical decisions. It stores one person's
> live location: run it only for yourself (or with the tracked
> person's informed consent), keep the hub on loopback or a private
> network behind HTTPS, and treat share links as secrets. External
> data sources have their own terms — see
> [docs/data-sources.md](docs/data-sources.md). Trasyi never fetches
> Yahoo/JR East train-status pages; it links to the official pages.

## Layout

```
packages/contracts   API types, validation, canonical static line data
packages/hub         TypeScript + Bun + bun:sqlite hub (domain + infra)
apps/web             React + Vite (public page / dashboard / share view)
apps/android         Kotlin + Compose client (:logic pure JVM + :app)
tools/parity         output-comparison parity harness + privacy assertions
scripts              boundary check, public-repo check, data generation
```

## Quickstart

```sh
bun install
bun run build:web
TRASYI_OWNER_PASSWORD='<choose one>' bun run dev
# hub on http://127.0.0.1:8787  (loopback by default)
```

The owner password is only a bootstrap: its scrypt hash is stored on
first boot, after which the environment variable should be removed.
Then open `/app`, log in, and register devices through the API
(`POST /api/v3/auth/device`).

Docker deployment (hub + web in one container) is also supported.
Copy `compose.example.yaml`, bind the published port to loopback or a
private-network address only, keep data on a bind mount, and set
`TRASYI_OWNER_PASSWORD` in the env file for the first boot only.

Verify everything (typecheck, tests, boundaries, public-repo scan,
parity harness, web build):

```sh
bun run verify
bun run verify:android   # needs JDK 17+ and Android SDK; see apps/android/README.md
```

## Privacy model

- Raw GPS coordinates are owner-only. Share payloads carry station/km
  position only — never coordinates, announcement records, location
  history, or linkage bodies. This is asserted mechanically by the
  parity harness and hub tests.
- Sharing is **off by default** (`TRASYI_SHARING_ENABLED=true` to opt
  in). Share links expire (default 30 days, max configurable), can be
  listed and revoked, and issuance/revocation is audited.
- Retention runs automatically: working GPS 30 days / 1,000 points,
  full GPS archive 90 days, announcements 1 year, events 30 days,
  expired tokens and share links purged. The admin endpoint defaults
  to dry-run.
- Web auth is an httpOnly cookie session; no token is stored in
  localStorage. Device refresh tokens rotate on every use, and reuse
  of a rotated token revokes the whole token family. Android stores
  tokens Keystore-encrypted, tracks only after explicit opt-in, and
  sends coordinates only to the user-configured hub (HTTPS, except a
  localhost dev hub behind an explicit toggle).
- Train status is never fetched from Yahoo/JR East pages (their terms
  prohibit secondary use); the hub reports it as unknown and links to
  the official pages. ATLAS linkage and ODPT are off by default and
  each is an explicit opt-in. ODPT data is
  shown only on authenticated surfaces with provider attribution,
  no-guarantee notice, generation time, and developer contact
  (`TRASYI_CONTACT_EMAIL`, required when ODPT is enabled), and is
  never forwarded;
  ATLAS-derived events are never redistributed (sync carries
  counts/kinds only).

## Safe defaults

Loopback bind, sharing off, linkage/ODPT off,
rate limiting on auth/share/public routes, security headers + CSP,
structured JSON logging (never tokens or coordinates), env validation
with [.env.example](.env.example).

## Documentation

- [DESIGN.md](DESIGN.md) — design rationale
- [docs/CLIENT_CONTRACT.md](docs/CLIENT_CONTRACT.md) — hub API contract for clients
- [docs/PARITY.md](docs/PARITY.md) — parity status
- [docs/data-sources.md](docs/data-sources.md) — external data sources and terms
- [docs/publishing.md](docs/publishing.md) — publishing checklist
- [apps/android/README.md](apps/android/README.md) — Android client

These documents are currently in English only.

## License

MIT — see [LICENSE](LICENSE). The license covers this repository's
code only. Station coordinates are derived from 国土数値情報 (N02,
CC BY 4.0; attribution in UI and `line.json` meta). No real timetable
is bundled: the hub loads an operator-supplied file
(`TRASYI_TIMETABLE_PATH`, see docs/data-sources.md) or a labeled
synthetic sample. It grants no rights to other external data; see
[docs/data-sources.md](docs/data-sources.md) for per-source terms and
the provenance of the bundled line dataset. `private: true` remains in
package.json to prevent accidental npm publication; it does not limit
the MIT grant. Third-party dependencies keep their own licenses
(React/Vite/TypeScript: MIT; Kotlin/Compose/coroutines/serialization:
Apache-2.0; JUnit test-only: EPL-1.0; the hub has zero runtime
dependencies).
