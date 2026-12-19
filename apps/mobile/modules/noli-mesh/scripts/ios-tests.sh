#!/bin/sh
# Runs the noli-mesh runtime's hosted unit tests on an iOS simulator, against
# the real NoliMesh library and without Expo or the app. Needs Xcode,
# XcodeGen, Node and python3.
#
#   apps/mobile/modules/noli-mesh/scripts/ios-tests.sh <simulator UDID> [xcodebuild arguments...]
#
# Extra arguments go to `xcodebuild test`, for example
# -only-testing:NoliMeshTransportTests/ForwarderTests.
#
# The transport's own tests need no simulator:
#   swift test --package-path apps/mobile/modules/noli-mesh/ios/Transport
set -eu
udid=${1:?usage: ios-tests.sh <simulator UDID> [xcodebuild arguments...]}
shift
module=$(cd "$(dirname "$0")/.." && pwd)
node "$module/scripts/mesh-core.mts" fetch ios
package=$(cd "$module/vendor/mesh-core/ios" && pwd -P)
abi=$(sed -n 's/^#define NOLI_MESH_ABI_VERSION \([0-9][0-9]*\)u.*/\1/p' "$package/noli_mesh.h")
conditions=""
if [ "${abi:-0}" -ge 2 ]; then conditions=NOLI_MESH_FORWARDED_DIAL; fi
cd "$module/ios/TestHost"
NOLI_MESH_XCFRAMEWORK="$package/NoliMesh.xcframework" NOLI_MESH_CONDITIONS="$conditions" xcodegen generate --quiet
xcodebuild test \
  -project NoliMeshTests.xcodeproj \
  -scheme NoliMeshRuntimeTests \
  -destination "id=$udid" \
  -derivedDataPath build \
  -collect-test-diagnostics never \
  "$@"
