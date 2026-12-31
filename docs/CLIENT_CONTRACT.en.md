# Client contract (for the Stage 2 Android client)

[English](CLIENT_CONTRACT.en.md) | [日本語](CLIENT_CONTRACT.md)

The hub API is v3-compatible with the previous implementation. This
document is the contract the Android rewrite (Kotlin + Compose +
Gradle, package `app.trasyi`) will consume. Types live in
`packages/contracts`; the static dataset for offline display is
generated to `packages/contracts/dist/line-data.json` by
`bun run generate:data`.

## Discovery and auth

1. `GET /.well-known/trasyi.json` → `{ api: ["v3"], features: [...],
estimateVersion: 3, serverTime }`. Only implemented/enabled
   features are advertised; do not assume v1/v2.
2. `POST /api/v3/auth/device { password, deviceName }` → 201
   `{ deviceId, accessToken, refreshToken, accessExpiresAt,
refreshExpiresAt }`. The password is used only here; never store it.
3. Send `Authorization: Bearer <accessToken>` (1 h). On 401, call
   `POST /api/v3/auth/refresh { refreshToken }` once and retry.
   Refresh tokens rotate on every use; **reusing an old refresh token
   revokes the whole family** — persist the newest pair atomically
   before using it.
4. Errors: `{ ok: false, error: { code, message, retryable } }`.
   `429` carries `Retry-After`.

## Riding and estimation

- `POST /api/v3/riding { date, dir, dep, arr, type }` (idempotency
  key supported), `DELETE /api/v3/riding`.
- `POST /api/v3/riding/announcements { kind, station?, delayMinutes?,
recordedAt? }`, kind in delay/departed/arrived/next/stopped.
- `POST /api/v3/riding/gps { lat, lng, acc?, ts? }` for GPS-only
  sharing (3 h TTL, refreshed by location batches).
- Estimates are computed by the hub only. Discard an estimate whose
  `computedAt` is more than 90 s older than `serverTime`; the client
  may fall back to the bundled sample timetable for display, but must
  label it as sample/offline.

## Location upload (outbox)

- `POST /api/v3/locations:batch { points: [{lat, lng, acc?, ts}] }`,
  1–100 points, with an `Idempotency-Key` header per batch.
- Response `{ stored, duplicates, ack: { lastTs } }`: **only
  `stored` points were persisted**. Remove from the outbox only
  points covered by the ack; duplicates are safe to drop.
- Same idempotency key + same body replays the response; same key +
  different body is processed as a new batch. Generate a fresh key
  per distinct batch.
- Points with future timestamps (>5 min skew) or out-of-range
  coordinates are rejected as a whole batch (400) — validate locally.

## Sync and events

- `GET /api/v3/sync?since=<cursor>` → full snapshot
  `{ cursor, serverTime, riding, announcements, estimate, line,
linkage }`, or `{ unchanged: true }` when idle and current.
  `linkage` is a counts/kinds digest only.
- `GET /api/v3/events` (SSE): replay from `Last-Event-ID`, 25 s
  heartbeat comments. Event types: `riding`, `estimate`,
  `locations`.
- `GET /api/v3/timetable` → `{source: "sample"|"user", sample, label,
trains[]}` (authenticated); display `label` wherever times are shown,
  especially the synthetic-sample warning.
- `GET /api/v3/linkage/odpt` (authenticated) → entries plus
  `attribution` (provider, no-guarantee notice, developer contact,
  JR East challenge caveat); display attribution and each entry's
  generation time (`dc:date`) wherever ODPT data appears. Sync carries
  the same attribution with the digest; share/public payloads never
  carry ODPT data.
- `GET /api/v3/line-status` (authenticated),
  `GET /api/v3/public-train-info` (public, 14 lines). Line status is
  always `unknown` with `officialLinks` (JR East / Yahoo!路線情報 /
  delay-certificate pages) for the user to open; the hub never fetches
  those pages. `sync.line.lines[].officialLinks` carries the same.

## Privacy rules for the client

- Raw coordinates go only to the hub over the authenticated channel;
  never embed them in share links or logs.
- Location collection is opt-in per ride; stop the foreground service
  when the ride ends or expires.
- Store tokens in encrypted storage; `allowBackup=false`.
- No default hub URL is baked in; the owner configures the endpoint.
  Prefer HTTPS or a private network; cleartext is not assumed.
