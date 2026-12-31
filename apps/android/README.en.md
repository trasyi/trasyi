# Trasyi Android (Stage 2 rewrite)

[日本語](README.md) | [English](README.en.md)

Kotlin + Jetpack Compose + Gradle Wrapper. Package `app.trasyi`
(preserved from the previous client for upgrade compatibility),
versionCode 4 / versionName 2.0.0 (previous: 3 / 1.1.1),
minSdk 26, targetSdk/compileSdk 35.

## Layout

```
logic/   pure Kotlin/JVM: v3 contract models, hub client, outbox policy,
         boarding selection, estimate formatting, hub-URL validation.
         No Android APIs; unit-tested incl. a real-socket stub-hub test.
app/     Compose UI (ホーム / 列車 / 乗車・GPS / 設定), foreground
         TrackingService, Keystore-encrypted session store, SQLite
         unified outbox.
```

Dependencies are deliberately minimal: Compose Material3,
activity-compose, kotlinx-coroutines, kotlinx-serialization. No Room
(single-table SQLite via SQLiteOpenHelper), no OkHttp
(HttpURLConnection), no Google Play services (LocationManager), no
analytics/third-party SDKs.

## Build

Prerequisites: JDK 17 or 21, Android SDK with platform 35 +
build-tools 35 (set `ANDROID_HOME`, or `sdk.dir` in
`apps/android/local.properties`, gitignored). The static line dataset
is generated from the single source of truth first:

```sh
bun run generate:data        # repo root; emits packages/contracts/dist/line-data.json
bun run verify:android       # :logic:test + :app:lintDebug + :app:assembleDebug
```

The Gradle build copies `line-data.json` into the app assets and fails
if the distributable copy is stale relative to
`packages/contracts/data/line.json` (`checkLineData` task). The asset
is not checked in under `apps/android`.

Debug APK: `app/build/outputs/apk/debug/app-debug.apk`.

### Toolchain provisioning (bare VM)

```sh
# Temurin JDK 21 from adoptium.net, Android command-line tools from
# dl.google.com, then:
sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
yes | sdkmanager --licenses
export JAVA_HOME=<jdk> ANDROID_HOME=<sdk>
```

## Signing

No keystore is in this repository, ever. Debug builds use the standard
debug key. For a release build that upgrades the previous app, point
the build at the owner's existing keystore via environment variables
(or `apps/android/keystore.properties`, gitignored):

```sh
TRASYI_KEYSTORE=/path/to/release.keystore \
TRASYI_KEYSTORE_PASSWORD=... TRASYI_KEY_ALIAS=... TRASYI_KEY_PASSWORD=... \
  ./gradlew :app:assembleRelease
```

Without these, release builds are unsigned. Note the previous client
shipped with a debug keystore intended for in-repo signing stability;
whether the installed app was signed with that debug key or a release
key decides which keystore an upgrade needs — verify on the device
before cutover (see docs/PARITY.md).

## Permissions rationale

- `INTERNET` — talk to the user-configured hub only.
- `ACCESS_FINE/COARSE_LOCATION` — GPS tracking, only after explicit
  opt-in from the 乗車・GPS tab. Background location is not requested;
  tracking runs as a foreground service started from the foreground.
- `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_LOCATION` — keep tracking
  alive with a persistent notification (with a stop action) while
  riding.
- `POST_NOTIFICATIONS` — show that tracking notification (API 33+).

## Privacy behavior

- Tracking is off by default and never starts on boot or login.
  Sampling: first fix, then ≥50 m movement or a 60 s heartbeat
  (carried over from the previous client); fixes worse than 100 m
  accuracy are dropped unless nothing better arrived for 60 s.
- Raw coordinates go only to the hub the user configured, over the
  authenticated v3 contract. They are not displayed in the UI or
  notification and never logged. No default hub URL is baked in.
- Cleartext HTTP is denied by the network security config except
  `localhost` / `127.0.0.1` / `10.0.2.2` (local-dev hub), and even
  then only with the explicit in-app toggle. A hub reached over any
  network — including a private/tailnet network — must use HTTPS.
- Session tokens are encrypted at rest with an Android Keystore
  AES-256-GCM key; `allowBackup=false`. The owner password is used
  only for device registration and never stored. Refresh rotation is
  persisted synchronously before use; a dead session returns to login.
- Offline outbox (SQLite): location points + riding commands in one
  ordered queue, replayed head-first with stable idempotency keys and
  exponential backoff + jitter (honoring `Retry-After`). Only
  ack-covered points are deleted; duplicates are dropped; permanent
  rejections (400/413) are dropped and counted in the UI. Location
  entries older than 24 h are pruned and the queue is capped, so the
  phone does not accumulate a location history.
- Estimates are hub-computed only (90 s freshness contract); a stale
  estimate is labeled as reference-only, never silently replaced by an
  on-device guess.

## Known limitations

- Sync is 30 s foreground polling; SSE (`/api/v3/events`) is deferred.
- No v1/v2 fallback: this client speaks v3 only (discovery-checked).
- Real-device GPS/background behavior is unverified until device
  testing at cutover.
