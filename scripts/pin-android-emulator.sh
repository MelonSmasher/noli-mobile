#!/usr/bin/env bash
# Replace the Android emulator and the API 36 google_apis x86_64 system image
# that sdkmanager installed (always the latest) with pinned revisions, checked
# against the SHA-1 Google's repository publishes. The brand
# gallery baselines are exact pixels, so they are only comparable on the
# emulator and image they were recorded on. Run after `sdkmanager --install`
# and `avdmanager create avd` (which need sdkmanager's package.xml, kept here).
#
#   scripts/pin-android-emulator.sh [cache dir]
set -euo pipefail

# Emulator 37.2.12 (build 16428233) and system image revision 7: the
# baselines in e2e/baselines/brand/android-*.
EMULATOR_ZIP=emulator-linux_x64-16428233.zip
EMULATOR_SHA1=cd7362ea55dfb86a418958138dc396e74165dd01
EMULATOR_REVISION=37.2.12
IMAGE_ZIP=x86_64-36_r07.zip
IMAGE_SHA1=c6bf44bdcd885bb902b4ba752d111a073ad7a817
IMAGE_REVISION=7

cache="${1:-${TMPDIR:-/tmp}/noli-android-pins}"
sdk="${ANDROID_HOME:?ANDROID_HOME is not set}"
mkdir -p "$cache"

fetch() {
  local url=$1 sha1=$2 file="$cache/$(basename "$1")"
  [ -f "$file" ] || curl -fsSL "$url" -o "$file"
  if [ "$(sha1sum "$file" | cut -d' ' -f1)" != "$sha1" ]; then
    echo "$file does not match the pinned SHA-1 $sha1" >&2
    rm -f "$file"
    exit 1
  fi
  echo "$file"
}

# Unpacks <zip> (one top-level directory) over <dir>, keeping <dir>/package.xml.
replace() {
  local zip=$1 dir=$2 tmp
  tmp="$(mktemp -d)"
  unzip -q "$zip" -d "$tmp"
  [ -f "$dir/package.xml" ] && cp "$dir/package.xml" "$tmp/package.xml"
  rm -rf "$dir"
  mv "$tmp"/*/ "$dir"
  [ -f "$tmp/package.xml" ] && mv "$tmp/package.xml" "$dir/package.xml"
  rm -rf "$tmp"
}

# Separate assignments, so a failed download or checksum stops the script.
emulator_zip="$(fetch "https://dl.google.com/android/repository/$EMULATOR_ZIP" "$EMULATOR_SHA1")"
image_zip="$(fetch "https://dl.google.com/android/repository/sys-img/google_apis/$IMAGE_ZIP" "$IMAGE_SHA1")"
replace "$emulator_zip" "$sdk/emulator"
replace "$image_zip" "$sdk/system-images/android-36/google_apis/x86_64"

revision() { sed -n 's/^Pkg.Revision=//p' "$1/source.properties"; }
emulator="$(revision "$sdk/emulator")"
image="$(revision "$sdk/system-images/android-36/google_apis/x86_64")"
if [ "$emulator" != "$EMULATOR_REVISION" ] || [ "$image" != "$IMAGE_REVISION" ]; then
  echo "pinned install reports emulator $emulator and system image $image; expected $EMULATOR_REVISION and $IMAGE_REVISION" >&2
  exit 1
fi
echo "Pinned emulator $emulator and system-images;android-36;google_apis;x86_64 revision $image."
