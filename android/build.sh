#!/bin/sh
# Builds dist/MaestrosBeats-<version>-android.apk.
# Local toolchain (Android SDK, Gradle, caches) lives in android/.toolchain.
set -e
cd "$(dirname "$0")"
T="$PWD/.toolchain"
export JAVA_HOME="${MAESTRO_JAVA_HOME:-$(/usr/libexec/java_home -v 21)}"
export ANDROID_HOME="${ANDROID_HOME:-$T/sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export GRADLE_USER_HOME="$T/gradle-home"
export ANDROID_USER_HOME="$T/android-user"
echo "sdk.dir=$ANDROID_HOME" > local.properties

mkdir -p keystore
if [ ! -f keystore/maestrosbeats.jks ]; then
  PW=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore keystore/maestrosbeats.jks -alias maestrosbeats \
    -keyalg RSA -keysize 2048 -validity 36500 -storepass "$PW" -keypass "$PW" \
    -dname "CN=Maestros Beats, O=EGsoftKR, C=KR" >/dev/null 2>&1
  printf 'storePassword=%s\nkeyPassword=%s\n' "$PW" "$PW" > keystore/maestrosbeats.properties
  chmod 600 keystore/maestrosbeats.properties keystore/maestrosbeats.jks
  echo "created signing key: android/keystore/maestrosbeats.jks (keep it — updates must be signed with the same key)"
fi

VERSION=$(node -p "require('../package.json').version")
"$T/gradle-8.11.1/bin/gradle" --no-daemon -q assembleRelease "$@"
mkdir -p ../dist
OUT="../dist/MaestrosBeats-${VERSION}-android.apk"
cp app/build/outputs/apk/release/app-release.apk "$OUT"
ls -lh "$OUT"
