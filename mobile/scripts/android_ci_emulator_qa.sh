#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_RUN_NUMBER:?GitHub did not provide GITHUB_RUN_NUMBER}"
export ANDROID_VERSION_CODE=$((20000 + GITHUB_RUN_NUMBER))

chmod +x ./gradlew
# Both Gradle runs get the same options, so the second finds every build output up to date.
gradle=(
  ./gradlew --no-daemon --build-cache -Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g"
  -PreactNativeArchitectures=x86_64
  -PhermesEnabled=true
  -Pandroid.enableMinifyInReleaseBuilds=true
  -Pandroid.enableShrinkResourcesInReleaseBuilds=true
)

# Build everything first, then run the device tests in a Gradle run of their own. The tests
# time real playback, and in one shared run the release build (Kotlin, R8) kept compiling
# next to them on the same machine. gradle-cache-seed.yml seeds the tasks of the first run.
# This job builds nothing else, so the app needs no clean first.
# The hostile-controller helper app is an androidTestUtil of the tests: only the connected
# task depends on it, assembleDebugAndroidTest does not build it.
"${gradle[@]}" \
  :loggerythm_player-native:assembleDebugAndroidTest \
  :loggerythm_player-hostile-controller:assembleDebug \
  :app:assembleRelease

"${gradle[@]}" :loggerythm_player-native:connectedDebugAndroidTest

npm --prefix .. run qa:android-release -- \
  --apk android/app/build/outputs/apk/release/app-release.apk \
  --startup-only \
  --output-dir android-smoke-evidence

cp app/build/outputs/apk/release/app-release.apk LoggeRythm-native-x86_64-qa.apk
sha256sum LoggeRythm-native-x86_64-qa.apk
