#!/bin/bash
# usage: run-device.sh <device id> <team id> [more xcodebuild arguments]
#
# Signs the share harness and its UI tests with the team and runs them on a device that has the
# Noli build under test installed (README.md). Signing is automatic: neither target has an
# entitlement, so the team's wildcard development profile covers them.
#
# Settings, from the environment:
#   NOLI_SHARE_PROJECT  required: the project each share is imported into, then cleared; use one
#                       whose new-task composer is empty
#   NOLI_APP_BUNDLE_ID  the Noli build under test (default codes.noli.mobile.preview)
#   NOLI_SHARE_TARGET   its name in the share sheet (default "Noli Preview")
#   NOLI_SHARE_ONLY     one test, for example test05HeicPhoto
#   NOLI_SHARE_KEEP=1   leave that test's import in the composer (with NOLI_SHARE_ONLY); clear it
#                       by hand afterwards
#   NOLI_SHARE_SCREENSHOTS=1  attach screenshots of Noli (they can show project names)
#   NOLI_SHARE_OUT      where results and build products go (default $TMPDIR/noli-share-harness,
#                       outside the repository: results can show what was on the device)
#   RESULTS             the .xcresult path (default $NOLI_SHARE_OUT/ShareHarness-<time>.xcresult)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
udid=${1:?device id}
team=${2:?team id}
shift 2
: "${NOLI_SHARE_PROJECT:?set NOLI_SHARE_PROJECT: each share is imported into that project and cleared}"
cd "$here"
if command -v xcodegen >/dev/null; then xcodegen generate --quiet; fi
[ -d NoliShareHarness.xcodeproj ] || { echo "Generate NoliShareHarness.xcodeproj with XcodeGen first." >&2; exit 1; }
out=${NOLI_SHARE_OUT:-${TMPDIR:-/tmp}/noli-share-harness}
mkdir -p "$out"
results=${RESULTS:-$out/ShareHarness-$(date +%Y%m%d-%H%M%S).xcresult}
only=()
if [ -n "${NOLI_SHARE_ONLY:-}" ]; then only=(-only-testing "NoliShareHarnessUITests/ShareSheetTests/$NOLI_SHARE_ONLY"); fi
set +e
env \
  TEST_RUNNER_NOLI_SHARE_PROJECT="$NOLI_SHARE_PROJECT" \
  TEST_RUNNER_NOLI_APP_BUNDLE_ID="${NOLI_APP_BUNDLE_ID:-codes.noli.mobile.preview}" \
  TEST_RUNNER_NOLI_SHARE_TARGET="${NOLI_SHARE_TARGET:-Noli Preview}" \
  TEST_RUNNER_NOLI_SHARE_KEEP="${NOLI_SHARE_KEEP:-0}" \
  TEST_RUNNER_NOLI_SHARE_SCREENSHOTS="${NOLI_SHARE_SCREENSHOTS:-0}" \
  TEST_RUNNER_NOLI_SHARE_RELAUNCH="${NOLI_SHARE_RELAUNCH:-1}" \
  xcodebuild test -project NoliShareHarness.xcodeproj -scheme NoliShareHarness \
  -destination "id=$udid" -derivedDataPath "$out/DerivedData" -resultBundlePath "$results" \
  -collect-test-diagnostics never \
  -allowProvisioningUpdates DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic \
  CODE_SIGN_IDENTITY="Apple Development" CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES \
  ${only[@]+"${only[@]}"} "$@"
rc=$?
echo "results: $results"
exit $rc
