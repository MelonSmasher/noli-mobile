#!/bin/zsh
# Runs the loopback probe on one device: is a suspended app's loopback port held, and does its
# listener survive? Needs Xcode, XcodeGen, an unlocked keychain (codesign over SSH) and an
# unlocked device. Usage: PROBE_TEAM_ID=<team> PROBE_DEVICE=<udid> [SQUAT_SECONDS=300] ./run.sh
set -eu
: "${PROBE_TEAM_ID:?set PROBE_TEAM_ID to your Apple team id}"
: "${PROBE_DEVICE:?set PROBE_DEVICE to the device UDID from xcrun devicectl list devices}"
cd "$(dirname "$0")"
OUT=results/$PROBE_DEVICE
mkdir -p "$OUT"
xcodegen generate >/dev/null
for target in ProbeListener ProbeSquatter; do
  xcodebuild -project LoopbackProbe.xcodeproj -scheme "$target" -configuration Debug \
    -destination "generic/platform=iOS" -derivedDataPath build -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$PROBE_TEAM_ID" build | grep -E "error:|BUILD (SUCCEEDED|FAILED)"
done
products=build/Build/Products/Debug-iphoneos
for app in ProbeListener ProbeSquatter; do
  xcrun devicectl device install app --device "$PROBE_DEVICE" "$products/$app.app" >/dev/null
done
xcrun devicectl device process launch --device "$PROBE_DEVICE" --terminate-existing codes.noli.probe.listener >/dev/null
sleep 12
# The squatter takes the foreground, so the listener is suspended while it tries the port.
xcrun devicectl device process launch --device "$PROBE_DEVICE" --terminate-existing codes.noli.probe.squatter >/dev/null
sleep "${SQUAT_SECONDS:-300}"
xcrun devicectl device process launch --device "$PROBE_DEVICE" codes.noli.probe.listener >/dev/null
sleep 12
for role in listener squatter; do
  xcrun devicectl device copy from --device "$PROBE_DEVICE" --domain-type appDataContainer \
    --domain-identifier "codes.noli.probe.$role" --source Documents/probe.log \
    --destination "$OUT/$role.log" >/dev/null
done
echo "Squatter binds that succeeded (expect 0):"
grep -c "BOUND" "$OUT/squatter.log" || true
echo "Listener after resume (expect refused, then answered after the rebind):"
grep -E "foreground:|after rebind" "$OUT/listener.log" | tail -2
