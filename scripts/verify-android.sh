#!/usr/bin/env bash
# ------------------------------------------------------------
# Android verify: logic unit tests (incl. stub-hub socket test), lint,
# debug APK assembly, line-data freshness. Requires JDK 17+ and the
# Android SDK (ANDROID_HOME or apps/android/local.properties sdk.dir).
# See apps/android/README.md for toolchain provisioning.
# ------------------------------------------------------------
set -euo pipefail
cd "$(dirname "$0")/../apps/android"
# ------------------------------------------------------------
# Some sandboxed VMs route JVM IPv4-loopback connections oddly (Gradle
# daemon client cannot reach its daemon); preferring the IPv4 stack in
# client + daemon + Kotlin daemon makes local builds reliable there and
# is harmless elsewhere.
# ------------------------------------------------------------
export GRADLE_OPTS="${GRADLE_OPTS:-} -Djava.net.preferIPv4Stack=true -Djdk.http.auth.tunneling.disabledSchemes="
./gradlew :logic:test :app:lintDebug :app:assembleDebug --console=plain \
  -Dorg.gradle.jvmargs="-Xmx1536m -Dfile.encoding=UTF-8 -Djava.net.preferIPv4Stack=true -Djdk.http.auth.tunneling.disabledSchemes=" \
  -Dkotlin.daemon.jvmargs="-Xmx1024m -Djava.net.preferIPv4Stack=true -Djdk.http.auth.tunneling.disabledSchemes="
echo "android verify ok"
ls -lh app/build/outputs/apk/debug/*.apk
