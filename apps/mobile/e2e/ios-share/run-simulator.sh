#!/bin/bash
# usage: run-simulator.sh <simulator id> [more xcodebuild arguments]
#
# Runs the share harness on a simulator that has a Noli build with its share extension installed.
# The project signs ad hoc for the simulator. A simulator has no paired machine, so without
# NOLI_SHARE_PROJECT each test stops at the "Start a task" check and leaves its share pending: run
# one test at a time (NOLI_SHARE_ONLY). Other settings as in run-device.sh.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
udid=${1:?simulator id}
shift
cd "$here"
if command -v xcodegen >/dev/null; then xcodegen generate --quiet; fi
[ -d NoliShareHarness.xcodeproj ] || { echo "Generate NoliShareHarness.xcodeproj with XcodeGen first." >&2; exit 1; }
results=${RESULTS:-$here/build/ShareHarness-sim-$(date +%Y%m%d-%H%M%S).xcresult}
only=()
if [ -n "${NOLI_SHARE_ONLY:-}" ]; then only=(-only-testing "NoliShareHarnessUITests/ShareSheetTests/$NOLI_SHARE_ONLY"); fi
env \
  TEST_RUNNER_NOLI_SHARE_PROJECT="${NOLI_SHARE_PROJECT:-}" \
  TEST_RUNNER_NOLI_APP_BUNDLE_ID="${NOLI_APP_BUNDLE_ID:-codes.noli.mobile.preview}" \
  TEST_RUNNER_NOLI_SHARE_TARGET="${NOLI_SHARE_TARGET:-Noli Preview}" \
  TEST_RUNNER_NOLI_SHARE_KEEP="${NOLI_SHARE_KEEP:-0}" \
  xcodebuild test -project NoliShareHarness.xcodeproj -scheme NoliShareHarness \
  -destination "id=$udid" -derivedDataPath "$here/build/DerivedData" -resultBundlePath "$results" \
  ${only[@]+"${only[@]}"} "$@"
echo "results: $results"
