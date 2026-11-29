#!/usr/bin/env bash
# Brand gallery screenshot regression on a booted emulator or
# simulator with the development build installed: reduced motion on, so the
# motifs show their still frames, then e2e/brand-gallery.yaml captures every
# section in Evergruv light and dark (the app follows the system appearance)
# and scripts/compare-screenshots.ts compares each capture with
# e2e/baselines/brand/<platform>-<appearance>/ pixel for pixel.
#
#   scripts/brand-gallery.sh android <adb serial> <output dir> [--update]
#   scripts/brand-gallery.sh ios <simulator udid> <output dir> [--update]
#
# <output dir> receives Maestro's output, the captures (actual/) and, on a
# mismatch, diff images with the changed pixels in red (diff/). --update
# replaces the baselines with the captures instead, and only when Maestro
# succeeded in both appearances and both capture sets hold exactly the
# flow's sections as readable PNGs; otherwise the baselines are left alone.
# BRAND_GALLERY_BASELINES (default e2e/baselines/brand) is where they live.
set -euo pipefail

platform="${1:?usage: brand-gallery.sh android|ios <device> <output dir> [--update]}"
device="${2:?missing device}"
output="${3:?missing output dir}"
update=false
[ "${4:-}" = --update ] && update=true
cd "$(dirname "$0")/.."
mkdir -p "$output"
output="$(cd "$output" && pwd)"
baselines="${BRAND_GALLERY_BASELINES:-e2e/baselines/brand}"
flow=e2e/brand-gallery.yaml

case "$platform" in
  android)
    # React Native reports reduced motion on Android when animations are off.
    for scale in animator_duration_scale transition_animation_scale window_animation_scale; do
      adb -s "$device" shell settings put global "$scale" 0
    done
    ;;
  ios)
    xcrun simctl spawn "$device" defaults write com.apple.Accessibility ReduceMotionEnabled -bool true
    ;;
  *)
    echo "unknown platform $platform" >&2
    exit 2
    ;;
esac

status=0
sets=()
for appearance in light dark; do
  set="$platform-$appearance"
  sets+=("$set")
  actual="$output/actual/$set"
  # Only this run's captures count: a reused output directory must not lend
  # an earlier run's screenshots to the comparison or to --update.
  rm -rf "$output/maestro-$appearance" "$actual" "$output/diff/$set"
  mkdir -p "$output/maestro-$appearance" "$actual"
  if [ "$platform" = android ]; then
    [ "$appearance" = dark ] && night=yes || night=no
    adb -s "$device" shell cmd uimode night "$night" > /dev/null
  else
    xcrun simctl ui "$device" appearance "$appearance"
  fi
  maestro --device "$device" test \
    -e APP_ID=codes.noli.mobile.dev -e SCHEME=noli-dev \
    -e PLATFORM="$platform" -e APPEARANCE="$appearance" \
    --test-output-dir "$output/maestro-$appearance" "$flow" || status=1

  find "$output/maestro-$appearance" -name "brand-$set-*.png" -print0 |
    while IFS= read -r -d '' file; do
      name="$(basename "$file")"
      cp "$file" "$actual/${name#"brand-$set-"}"
    done
  if [ "$update" = false ]; then
    bun scripts/compare-screenshots.ts "$baselines/$set" "$actual" --diff "$output/diff/$set" || status=1
  fi
done

if [ "$update" = true ]; then
  for set in "${sets[@]}"; do
    bun scripts/compare-screenshots.ts --complete "$output/actual/$set" "$flow" || status=1
  done
  if [ "$status" -ne 0 ]; then
    echo "Baselines left unchanged: the capture run failed or is incomplete." >&2
    exit 1
  fi
  # Both sets are complete: stage them next to the baselines, then swap.
  for set in "${sets[@]}"; do
    rm -rf "$baselines/.$set.new" && cp -R "$output/actual/$set" "$baselines/.$set.new"
  done
  for set in "${sets[@]}"; do
    rm -rf "$baselines/$set" && mv "$baselines/.$set.new" "$baselines/$set"
  done
  echo "Updated ${sets[*]} in $baselines."
fi
exit "$status"
