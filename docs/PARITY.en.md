# Parity status (rewrite Stages 1-2)

[English](PARITY.en.md) | [日本語](PARITY.md)

Baseline: previous implementation (audit in the redesign proposal).
Parity is asserted against documented contracts and extracted rules.
Static data provenance has since been replaced for public release:
station coordinates are 国土数値情報 N02-derived (CC BY 4.0) and the
timetable is operator-supplied or a labeled synthetic sample
(deviation 15; docs/data-sources.md).

Status key: **implemented** / **fixture-only** (parser/client done,
live use opt-in and unverified) / **deferred** / **dropped-candidate**.

## Implemented

- Riding state set/clear, announcements (delay/departed/arrived/next/
  stopped), GPS-only state (3 h TTL, direction inference).
- Arrival estimation: loaded-timetable routes with pattern rebuild +
  distance interpolation, pattern fallback, announcement anchors,
  GPS reverse estimation, blending, line-wide fallback, Asia/Tokyo
  fixed clock, output shape (delay/ETA/phase/position/stops).
- Train status: **not fetched** (see deliberate deviation 14). Core 3
  - public 14 lines report honest `unknown` with outbound official
    links (JR East, Yahoo!路線情報, delay certificate).
- Auth: device registration (password only at registration), access
  1 h / refresh 90 d rotation, device list/revoke, password change
  revoking all sessions, hashed tokens, scrypt password hash.
- Share view payload boundary (station/km only), public page,
  dashboard (riding control, device management, share management,
  password change), night theme.
- Sync (cursor/unchanged), SSE (Last-Event-ID replay, 25 s
  heartbeat), locations batch (ack = persisted count, idempotency
  semantics), timetable, locations-full JSON/CSV export (owner only).
- Linkage: ATLAS REST recovery + SSE client, 9 linked kinds, digest
  on sync, detail endpoint owner-only; ODPT normalization for the two
  operators. Both opt-in, disabled by default, verified against a
  local mock / fixtures only.
- Retention periods (GPS working 30 d/1,000 pts, full 90 d,
  announcements 1 y, idempotency 7 d, linkage 200/30 d, share max
  180 d) — now automatic instead of manual-only.
- Android client (Stage 2, apps/android): Kotlin + Compose + Gradle
  Wrapper, package `app.trasyi`, versionCode 4 / 2.0.0, minSdk 26,
  targetSdk 35. Login = hub URL (user-configured, no baked default) +
  discovery v3 check + device registration; tokens Keystore-encrypted
  (was plain SharedPreferences), refresh rotation persisted before use.
  Foreground TrackingService, opt-in only, 50 m / 60 s sampling
  (carried over), accuracy filter added. Unified SQLite outbox
  (locations + riding/announcement/clear/GPS-only commands, ordered
  replay, leading-location batches of 100, ack-covered deletion incl.
  all-duplicates null-lastTs, stable per-install idempotency keys,
  backoff + jitter honoring Retry-After, 400/413 permanent-drop with
  UI count, 24 h location pruning, 10,000-entry cap). Boarding
  selection from the contracts-generated line data (asset copied at
  build, freshness-checked), announcements (5 kinds, station, delay),
  estimate display with 90 s freshness labeling, line status, night
  theme, Japanese UI. No personal content (school timetable, fares,
  reference notes), no baked hub endpoint, no in-repo keystore.

## Deliberate deviations (intentional differences)

Recorded in `tools/parity/run.ts` (`INTENTIONAL_DIFFERENCES`):

1. Discovery advertises `["v3"]` only (was v1/v2/v3 with v1/v2
   unimplemented) and lists only enabled features.
2. `sync.unchanged` only when no ride is active; the estimate is
   recomputed fresh on every sync otherwise.
3. Estimate `source` is structural, not derived from reason text.
4. GPS position requires projection within 1 km of the line.
5. Future-dated announcements/locations beyond small clock skew are
   stale, not fresh.
6. Share issuance is opt-in, default 30 days (max 180), with list /
   revoke / audit (was always-on, 180 days, no revocation path).
7. Web auth via httpOnly cookie (was localStorage full-access token).
8. Refresh-token reuse revokes the whole family (was plain 401).
9. Rate limiting + security headers/CSP added; boundary validation
   on all routes (lat/lng ranges, future ts, date/dir/time formats,
   station names, delay range).
10. Locations dedupe key is (device, ts), not global ts.
11. No DB seed tables for stations/trains; contracts dataset is the
    single source. Research-note content is not carried over
    (personal content); the field ships empty.
12. Android deliberate deviations from the previous client: v3-only
    (no Cookie login, no v1/v2 fallback), HTTPS required beyond a
    localhost dev hub (was cleartext with a baked personal endpoint),
    no raw coordinates on screen, no on-device estimate fallback
    (stale hub estimate is labeled), announcement memo dropped (v3
    has no memo field), announcement clear dropped (no v3 equivalent),
    GPS-only via `POST /api/v3/riding/gps` on first fix, tracking
    stops with ride end/logout, sync via 30 s foreground polling
    (SSE deferred).
13. New endpoints: `POST /api/v3/auth/web-session`,
    `POST /api/v3/auth/logout`, `GET /api/v3/share-links`,
    `DELETE /api/v3/share-links/:id`. `POST /api/v3/share-link`
    accepts optional `{days, label}` and returns `id` + `path` in
    addition to `token`/`expiresAt`.

14. Yahoo/JR East train-status scraping removed entirely (fetchers,
    HTML parsers, env flag, fixtures): provider terms prohibit
    secondary/saved use with no personal-use exception. Line status
    is honest `unknown` plus outbound official links; estimation
    delay inputs are manual announcements, GPS, and ODPT where it
    applies. The line-wide max-delay fallback therefore has no
    scraped material and stays inactive unless a licensed source is
    wired in later.

15. Bundled real timetable removed; station coordinates replaced with
    N02-derived CC BY values. Timetable is operator-supplied
    (`TRASYI_TIMETABLE_PATH` import format + legacy converter) with a
    labeled synthetic sample as the bundled fallback, in hub, Web,
    and Android. Estimation/boarding behavior is unchanged given the
    same timetable input.

## Deferred

- Android SSE consumption (`/api/v3/events`); 30 s polling for now.
- Android release signing continuity: which key signed the installed
  previous app (in-repo debug keystore vs release key) must be
  confirmed on device before an upgrade build is produced.
- Data migration tool (previous KV/DB -> this schema) and cutover.
- LINE notification (was a disabled frame; not carried over).
- Live verification of ODPT/ATLAS against real endpoints
  (no live calls were made in this stage).
- Personal content (recommended trains, reference notes) — to return
  as user configuration/data, not bundled code, if wanted.

## Dropped candidates (need owner approval to finalize)

- v1/v2 client paths and discovery advertisement (already not
  implemented here).
- Bundled personal content and evidence files in the repository.
- Debug keystore in-repo (not carried over).

## Unverified

- Exact equality with the previous hub's `line-data.json` (unread;
  recovered equivalent used instead).
- Phase 5 comparison results file (unread).
- Real-device Android behavior (GPS accuracy/background restrictions,
  foreground-service behavior across OEM skins, upgrade install over
  the previous app), production/shadow state, and live external
  responses (not touched in this stage). Android verification so far
  is JVM unit tests + stub-hub socket test + lint + debug APK build.
- Timetable currency beyond the 2026-11-28 sync note in the source
  dataset.
