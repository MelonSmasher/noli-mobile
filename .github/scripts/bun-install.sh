#!/usr/bin/env bash
# Every install starts from an empty bun cache, so the job downloads the
# packages itself instead of reusing an extracted copy. bun.lock carries only
# the registry's integrity for the Noli packages, so
# check-contracts-provenance.ts then checks each Noli package tarball
# (contracts and presentation) against the Noli release's provenance.json and
# the installed trees against the tarballs.
set -euo pipefail

export BUN_INSTALL_CACHE_DIR="${RUNNER_TEMP:?}/noli-bun-cache"
rm -rf "$BUN_INSTALL_CACHE_DIR"
bun install --frozen-lockfile
bun scripts/check-contracts-provenance.ts
