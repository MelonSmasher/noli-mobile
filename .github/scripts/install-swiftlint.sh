#!/usr/bin/env bash
# SwiftLint for scripts/native-static-check.ts swift, the version the Brewfile
# installed when it was pinned, from its release archive checked by SHA-256.
set -euo pipefail

SWIFTLINT_VERSION=0.65.1
SWIFTLINT_SHA256=c1e429b0599cf1b516f369a2d9ec04eaf0e436f3c12b637df8851fa52ff694d0

archive="${RUNNER_TEMP:?}/portable_swiftlint.zip"
curl -fsSL --retry 3 "https://github.com/realm/SwiftLint/releases/download/${SWIFTLINT_VERSION}/portable_swiftlint.zip" -o "$archive"
echo "${SWIFTLINT_SHA256}  $archive" | shasum -a 256 -c -
mkdir -p "$RUNNER_TEMP/swiftlint"
unzip -q -o "$archive" -d "$RUNNER_TEMP/swiftlint"
echo "$RUNNER_TEMP/swiftlint" >> "${GITHUB_PATH:?}"
test "$("$RUNNER_TEMP/swiftlint/swiftlint" version)" = "$SWIFTLINT_VERSION"
