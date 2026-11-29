#!/usr/bin/env bash
# sdkmanager unzips each download without checking it against the SHA-1 the
# repository publishes, so a transfer cut short fails with "Error on ZipFile
# unknown archive" (serving a truncated NDK through SDK_TEST_BASE_URL
# reproduces that message exactly). A fresh download is the fix: retry
# (sdkmanager downloads again each time) and accept the result only when every
# requested package is listed as installed.
# Licences are accepted in the runner image. No `yes |`: under pipefail its
# SIGPIPE fails the step (exit 141).
#
#   .github/scripts/sdk-install.sh <package>...
set -euo pipefail

for attempt in 1 2 3; do
  if sdkmanager --install "$@" > /dev/null; then
    installed="$(sdkmanager --list_installed 2>/dev/null | awk -F'|' '{ gsub(/ /, "", $1); print $1 }')" || installed=""
    missing=""
    for package in "$@"; do
      printf '%s\n' "$installed" | grep -Fxq "$package" || missing="$missing $package"
    done
    test -z "$missing" && exit 0
    echo "sdkmanager exited 0 but did not install:$missing"
  fi
  test "$attempt" -lt 3 || break
  echo "sdk-install: attempt $attempt of 3 failed; downloading again in $((attempt * 15))s"
  sleep $((attempt * 15))
done
echo "sdk-install: could not install $*"
exit 1
