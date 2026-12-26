#!/bin/bash
# usage: run-simulator.sh <simulator id> [more xcodebuild arguments]
#
# Runs the share harness on a simulator that has a Noli build with its share extension installed.
# The project signs ad hoc for the simulator. A simulator has no paired machine, so without
# NOLI_SHARE_PROJECT each test stops once the share opens Noli and leaves it pending: run one test at
# a time (NOLI_SHARE_ONLY). For a development build, set NOLI_SHARE_RELAUNCH=0 (its relaunch shows
# the development launcher) and leave Noli at Home first. Other settings as in run-device.sh.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
udid=${1:?simulator id}
shift
[ "${NOLI_SHARE_TEST_INSTALL:-}" = 1 ] || {
  echo "Set NOLI_SHARE_TEST_INSTALL=1: run this only against a disposable test install of Noli (README.md)." >&2
  exit 1
}
if [ "${NOLI_APP_BUNDLE_ID:-}" = codes.noli.mobile ]; then
  echo "The store build of Noli holds someone's real data; use a preview or development build." >&2
  exit 1
fi
if [ "${NOLI_SHARE_KEEP:-0}" = 1 ] && [ -z "${NOLI_SHARE_ONLY:-}" ]; then
  echo "NOLI_SHARE_KEEP=1 keeps a test's share in Noli: use it with NOLI_SHARE_ONLY, one test." >&2
  exit 1
fi
cd "$here"
if command -v xcodegen >/dev/null; then xcodegen generate --quiet; fi
[ -d NoliShareHarness.xcodeproj ] || { echo "Generate NoliShareHarness.xcodeproj with XcodeGen first." >&2; exit 1; }
out=${NOLI_SHARE_OUT:-${TMPDIR:-/tmp}/noli-share-harness}
mkdir -p "$out"
if [ -n "${NOLI_SHARE_PROJECT:-}" ] && [ "${NOLI_SHARE_RELAUNCH:-1}" = 0 ]; then
  echo "NOLI_SHARE_RELAUNCH=0 is only for a test without NOLI_SHARE_PROJECT: a running Noli can hold a dismissed share." >&2
  exit 1
fi
if [ -z "${NOLI_SHARE_PROJECT:-}" ] && [ -z "${NOLI_SHARE_ONLY:-}" ]; then
  echo "Without NOLI_SHARE_PROJECT each test leaves its share pending: set NOLI_SHARE_ONLY to one test." >&2
  exit 1
fi
results=${RESULTS:-$out/ShareHarness-sim-$(date +%Y%m%d-%H%M%S).xcresult}
only=()
if [ -n "${NOLI_SHARE_ONLY:-}" ]; then only=(-only-testing "NoliShareHarnessUITests/ShareSheetTests/$NOLI_SHARE_ONLY"); fi
set +e
env \
  TEST_RUNNER_NOLI_SHARE_TEST_INSTALL="$NOLI_SHARE_TEST_INSTALL" \
  TEST_RUNNER_NOLI_SHARE_PROJECT="${NOLI_SHARE_PROJECT:-}" \
  TEST_RUNNER_NOLI_APP_BUNDLE_ID="${NOLI_APP_BUNDLE_ID:-codes.noli.mobile.preview}" \
  TEST_RUNNER_NOLI_SHARE_TARGET="${NOLI_SHARE_TARGET:-Noli Preview}" \
  TEST_RUNNER_NOLI_SHARE_KEEP="${NOLI_SHARE_KEEP:-0}" \
  TEST_RUNNER_NOLI_SHARE_SCREENSHOTS="${NOLI_SHARE_SCREENSHOTS:-0}" \
  TEST_RUNNER_NOLI_SHARE_RELAUNCH="${NOLI_SHARE_RELAUNCH:-1}" \
  xcodebuild test -project NoliShareHarness.xcodeproj -scheme NoliShareHarness \
  -destination "id=$udid" -derivedDataPath "$out/DerivedData" -resultBundlePath "$results" \
  -collect-test-diagnostics never -test-timeouts-enabled YES \
  ${only[@]+"${only[@]}"} "$@"
rc=$?
echo "results: $results"
exit $rc
