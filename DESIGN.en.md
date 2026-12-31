# Trasyi design (rewrite, Stages 1-2)

[English](DESIGN.en.md) | [日本語](DESIGN.md)

## Premise

Single owner, single node. One person's riding state on one line;
family gets a read-only share view. No multi-tenancy, no horizontal
scaling, no public sign-up. Where that premise could break (share
links, public train info, future webhooks), the design adds rate
limiting, scoping, and opt-in switches instead of generality.

## Architecture

```
apps/web (React+Vite) ──imports──> packages/contracts <──imports── packages/hub
apps/android (:logic + :app) ──v3 contract──> hub; line-data asset generated from contracts
tools/parity ──imports──> contracts + hub (test harness only)
```

Boundaries are enforced by `scripts/check-boundaries.ts`:

- `packages/contracts` — API shapes, validation helpers, and the
  canonical static dataset (`data/line.json`: 19 stations with
  N02-derived CC BY coordinates, stop patterns; plus the labeled
  synthetic `data/sample-timetable.json`). Imports nothing. Real
  timetable data is operator-supplied at runtime, never bundled.
- `packages/hub/src/domain` — pure logic: estimation, official
  train-information links, linkage rules (kinds, SSE parsing, ODPT
  normalization). Imports contracts + domain only. No I/O.
- `packages/hub/src/infra` — SQLite schema/migrations, auth/share
  services, riding persistence, retention, rate limiting, config,
  logging, and the opt-in external clients (ATLAS REST+SSE, ODPT
  poller). Train status is never fetched (official links only).
- `packages/hub/src/app.ts` — routing and cross-cutting concerns
  (auth, rate limits, security headers, idempotent replay, error
  shape). It contains no domain rules.
- `apps/web` — three surfaces (public `/`, dashboard `/app`, share
  `/s/:token`) as one SPA served by the hub. Imports contracts only.
- `apps/android/logic` — pure Kotlin/JVM: contract models, hub client
  (refresh rotation persisted before use), unified outbox policy
  (ack-covered deletion, backoff, retention), boarding selection,
  estimate formatting, hub-URL validation. JVM-tested, including a
  real-socket stub-hub test.
- `apps/android/app` — Compose UI, foreground TrackingService
  (opt-in only, 50 m / 60 s sampling), Keystore-encrypted session
  store, SQLite unified outbox (locations + riding commands, ordered
  replay, stable idempotency keys). Package `app.trasyi` preserved;
  no keystore in repo; cleartext restricted to localhost dev hubs.

Static data has exactly one source. Hub and web import it through
contracts; `bun run generate:data` validates it and emits
`packages/contracts/dist/line-data.json` (line data + sample timetable)
for non-TS clients (Android). There is no DB seed copy and no
hand-synced duplicates. The hub timetable comes from
`TRASYI_TIMETABLE_PATH` (validated import format) or the sample;
Android fetches it from the hub and falls back to the bundled sample.

## Decisions

- **API stays v3-compatible** so the Android client and parity checks
  survive the rewrite; internals are new. Discovery is honest: it
  advertises `["v3"]` and only the features actually enabled.
  Deliberate contract deviations are listed in docs/PARITY.md.
- **Estimation is hub-only** and always recomputed for the request
  time (90-second freshness contract). Rules: announcement anchors
  (30 min freshness, 0–180 clamp), GPS reverse estimation (line
  projection; 3 min / 1000 m / 1 km / 3 km gates), anchor+GPS
  blending, line-wide max-delay fallback (factors 0.3/0.5/0.6/0.9,
  5-minute rounding). All wall-clock math is fixed to Asia/Tokyo.
- **Sync cursor = persisted event log id.** `unchanged` is returned
  only when nothing time-sensitive is active. SSE replays from
  `Last-Event-ID` with a 25 s heartbeat.
- **Ack means persisted.** Location batches report `stored` (actually
  written) separately from `duplicates`; idempotency keys replay
  same-key+same-body and process same-key+different-body as new.
- **Tokens are hashed at rest** (SHA-256), passwords scrypt-hashed.
  Access 1 h, refresh 90 days with rotation + reuse detection
  (family revocation). Web sessions are httpOnly cookies (30 days),
  CSRF-defended by SameSite=Lax plus a required client header on
  mutations.
- **Transactions** wrap every multi-write operation (registration,
  rotation, password change, batch insert, retention, linkage
  persist). SQLite runs WAL + foreign keys + busy timeout.
- **Retention is automatic** (hourly by default) with a dry-run admin
  endpoint. Location data is kept minimally; see README.
- **External integrations are opt-in and honest when off**: line
  status always reports `unknown` with outbound official links (Yahoo/
  JR East pages are never fetched — their terms prohibit secondary
  use), linkage/ODPT report `enabled: false`, and no network traffic
  happens.
- **License boundaries are structural**: ODPT bodies only leave
  through authenticated endpoints; ATLAS bodies likewise, with sync
  carrying a counts/kinds digest only. There is no outbound
  forwarding route for either.

## Remaining stages

Data migration tool from the previous hub; cutover procedure
(including real-device Android verification and signing-key
confirmation); SSE consumption in Android (30 s polling for now).
LINE notification and live ODPT remain undecided and are not stubbed
into existence — the config switches exist, the features report
disabled until implemented and enabled.
