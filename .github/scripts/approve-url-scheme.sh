#!/usr/bin/env bash
# Pre-approves an app's own link scheme on a created simulator that has not
# booted yet, so `simctl openurl` (Maestro's openLink) opens the app directly
# instead of iOS asking "Open in “<app>”?". On GitHub's macOS runners
# Maestro's tap on that prompt's Open button often does not reach the app
# (mobile-dev-inc/Maestro#2610), and the prompt then covers later flows.
#
#   .github/scripts/approve-url-scheme.sh <udid> <scheme> <bundle id>
set -euo pipefail

udid="${1:?usage: approve-url-scheme.sh <udid> <scheme> <bundle id>}"
scheme="${2:?usage: approve-url-scheme.sh <udid> <scheme> <bundle id>}"
bundle="${3:?usage: approve-url-scheme.sh <udid> <scheme> <bundle id>}"

device="$HOME/Library/Developer/CoreSimulator/Devices/$udid"
test -d "$device" || { echo "approve-url-scheme.sh: no simulator $udid" >&2; exit 1; }
prefs="$device/data/Library/Preferences"
mkdir -p "$prefs"
plist="$prefs/com.apple.launchservices.schemeapproval.plist"
test -f "$plist" || plutil -create xml1 "$plist"
# Key path dots are escaped: the key itself contains dots.
plutil -replace "com\.apple\.CoreSimulator\.CoreSimulatorBridge-->$scheme" -string "$bundle" "$plist"
echo "Approved $scheme:// for $bundle on $udid."
