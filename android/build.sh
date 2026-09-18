#!/bin/sh
# Builds dist/LINKBEAT.apk. Every tool (SDK, Gradle, caches) lives in android/.toolchain.
set -e
cd "$(dirname "$0")"
T="$PWD/.toolchain"
export JAVA_HOME="${LINKBEAT_JAVA_HOME:-$(/usr/libexec/java_home -v 21)}"
export ANDROID_HOME="$T/sdk" ANDROID_SDK_ROOT="$T/sdk"
export GRADLE_USER_HOME="$T/gradle-home" ANDROID_USER_HOME="$T/android-user"
echo "sdk.dir=$T/sdk" > local.properties

if [ ! -f keystore/linkbeat.jks ]; then
  PW=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore keystore/linkbeat.jks -alias linkbeat -keyalg RSA -keysize 2048 \
    -validity 36500 -storepass "$PW" -keypass "$PW" -dname "CN=LINKBEAT, O=Personal, C=KR" >/dev/null 2>&1
  printf 'storePassword=%s\nkeyPassword=%s\n' "$PW" "$PW" > keystore/keystore.properties
  chmod 600 keystore/keystore.properties keystore/linkbeat.jks
  echo "created signing key: android/keystore/linkbeat.jks (keep it — updates must be signed with the same key)"
fi

"$T/gradle-8.11.1/bin/gradle" --no-daemon -q assembleRelease "$@"
mkdir -p ../dist
cp app/build/outputs/apk/release/app-release.apk ../dist/LINKBEAT.apk
ls -la ../dist/LINKBEAT.apk
