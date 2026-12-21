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
abi=$(sed -n 's/^#define[[:space:]]*NOLI_MESH_ABI_VERSION[[:space:]]*\([0-9][0-9]*\)[uU]*.*/\1/p' "$package/noli_mesh.h")
if [ "$abi" != 2 ]; then
  echo "ios-tests: $package/noli_mesh.h is mobile_c_abi ${abi:-unknown}; this module needs 2." >&2
  echo "Run: node apps/mobile/modules/noli-mesh/scripts/mesh-core.mts fetch ios android" >&2
  exit 1
fi
cd "$module/ios/TestHost"
NOLI_MESH_XCFRAMEWORK="$package/NoliMesh.xcframework" xcodegen generate --quiet
xcodebuild test \
  -project NoliMeshTests.xcodeproj \
  -scheme NoliMeshRuntimeTests \
  -destination "id=$udid" \
  -derivedDataPath build \
  -collect-test-diagnostics never \
  "$@"
