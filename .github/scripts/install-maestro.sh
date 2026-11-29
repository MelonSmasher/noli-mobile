#!/usr/bin/env bash
# Maestro CLI, pinned by version and by the SHA-256 of its release archive,
# installed under the runner's temp directory and put on PATH for the
# following steps. Maestro runs on the JDK the job sets up.
set -euo pipefail

MAESTRO_VERSION=2.11.0
MAESTRO_SHA256=5384593cb4e7a106489e75a821d157dd43f4e438df6bc308b72e82c685e1283a

archive="${RUNNER_TEMP:?}/maestro.zip"
curl -fsSL --retry 3 "https://github.com/mobile-dev-inc/maestro/releases/download/cli-${MAESTRO_VERSION}/maestro.zip" -o "$archive"
echo "${MAESTRO_SHA256}  $archive" | shasum -a 256 -c -
rm -rf "$RUNNER_TEMP/maestro"
unzip -q "$archive" -d "$RUNNER_TEMP"
echo "$RUNNER_TEMP/maestro/bin" >> "${GITHUB_PATH:?}"
"$RUNNER_TEMP/maestro/bin/maestro" --version
