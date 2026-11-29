#!/usr/bin/env bash
# Android predictive back check on a booted Android 14+
# emulator with the app installed: gesture navigation on, e2e/predictive-back.yaml
# (two edge swipes), then scripts/check-predictive-back.ts on the system's back
# navigation log (tag CoreBackPreview): both gestures must reach the app's
# predictive back callback.
#
#   scripts/predictive-back.sh <adb serial> <package> <scheme> <output dir>
set -euo pipefail

serial="${1:?usage: predictive-back.sh <adb serial> <package> <scheme> <output dir>}"
package="${2:?missing package}"
scheme="${3:?missing scheme}"
output="${4:?missing output dir}"
cd "$(dirname "$0")/.."
mkdir -p "$output"

sdk="$(adb -s "$serial" shell getprop ro.build.version.sdk | tr -d '\r')"
if [ "$sdk" -lt 34 ]; then
  echo "$serial runs API $sdk; predictive back needs Android 14 (API 34) or later" >&2
  exit 1
fi
# The emulator image defaults to three-button navigation, where back is a key
# press; edge swipes need gesture navigation.
adb -s "$serial" shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.gestural
adb -s "$serial" logcat -c
maestro --device "$serial" test -e APP_ID="$package" -e SCHEME="$scheme" \
  --test-output-dir "$output" e2e/predictive-back.yaml
adb -s "$serial" logcat -d -s CoreBackPreview:D ShellBackPreview:D > "$output/back-navigation.txt"
bun scripts/check-predictive-back.ts "$output/back-navigation.txt" "$package" 2
