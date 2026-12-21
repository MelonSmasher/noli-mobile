#!/bin/sh
# Runs the share extension's hosted unit tests on an iOS simulator, without
# Expo or the app. Needs Xcode and XcodeGen.
#
#   apps/mobile/plugins/share-extension/ios-tests.sh <simulator UDID> [xcodebuild arguments...]
set -eu
udid=${1:?usage: ios-tests.sh <simulator UDID> [xcodebuild arguments...]}
shift
cd "$(dirname "$0")/TestHost"
xcodegen generate --quiet
xcodebuild test \
  -project NoliShareExtensionTests.xcodeproj \
  -scheme NoliShareExtensionUnitTests \
  -destination "id=$udid" \
  -derivedDataPath build \
  -collect-test-diagnostics never \
  "$@"
