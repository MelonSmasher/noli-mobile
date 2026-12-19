#!/bin/sh
# Runs the noli-storage module's hosted unit tests on an iOS simulator,
# without Expo or the app. Needs Xcode and XcodeGen.
#
#   apps/mobile/modules/noli-storage/scripts/ios-tests.sh <simulator UDID> [xcodebuild arguments...]
#
# Extra arguments go to `xcodebuild test`, for example
# -only-testing:NoliStorageUnitTests/LegacyWipeTests.
set -eu
udid=${1:?usage: ios-tests.sh <simulator UDID> [xcodebuild arguments...]}
shift
module=$(cd "$(dirname "$0")/.." && pwd)
cd "$module/ios/TestHost"
xcodegen generate --quiet
xcodebuild test \
  -project NoliStorageTests.xcodeproj \
  -scheme NoliStorageUnitTests \
  -destination "id=$udid" \
  -derivedDataPath build \
  -collect-test-diagnostics never \
  "$@"
