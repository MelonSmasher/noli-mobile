#!/usr/bin/env bash
# Puts the runner image's Android SDK tools (sdkmanager, avdmanager, adb, the
# emulator) on PATH for the following steps and checks the JDK Gradle needs.
set -euo pipefail

sdk="${ANDROID_HOME:?the runner image provides the Android SDK in ANDROID_HOME}"
{
  echo "$sdk/cmdline-tools/latest/bin"
  echo "$sdk/platform-tools"
  echo "$sdk/emulator"
} >> "${GITHUB_PATH:?}"
java_version="$(java -version 2>&1)"
grep -q 'version "21' <<<"$java_version" || { echo "JDK 21 required"; exit 1; }
