#!/usr/bin/env bash
# The iOS toolchain on the hosted macOS image: the Xcode the job selects with
# DEVELOPER_DIR, the iOS 27.0 simulator runtime and CocoaPods 1.17.0 (README:
# toolchain).
set -euo pipefail

COCOAPODS_VERSION=1.17.0

# Each tool's whole output is read before it is tested: `grep -q` stops at
# the first match, and under pipefail the writer's broken pipe fails the step.
version="$(xcodebuild -version)"
printf '%s\n' "$version"
test "$(printf '%s\n' "$version" | sed -n 1p)" = "Xcode 27.0" || { echo "Xcode 27.0 required (DEVELOPER_DIR=${DEVELOPER_DIR:-unset})"; exit 1; }
runtimes="$(xcrun simctl list runtimes)"
grep -q 'com\.apple\.CoreSimulator\.SimRuntime\.iOS-27-0$' <<<"$runtimes" || { echo "the iOS 27.0 simulator runtime is not installed"; exit 1; }
if [ "$(pod --version 2>/dev/null || true)" != "$COCOAPODS_VERSION" ]; then
  gem install --user-install --no-document cocoapods -v "$COCOAPODS_VERSION"
  bin="$(ruby -e 'print Gem.user_dir')/bin"
  echo "$bin" >> "${GITHUB_PATH:?}"
  export PATH="$bin:$PATH"
fi
test "$(pod --version)" = "$COCOAPODS_VERSION" || { echo "CocoaPods $COCOAPODS_VERSION required, found $(pod --version)"; exit 1; }
