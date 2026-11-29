#!/usr/bin/env bash
# Fails unless every APK given is signed by exactly one signer: the project
# release key. A wrong keystore secret therefore fails the build instead of
# publishing an APK that cannot update an installed one.
#
#   .github/scripts/verify-apk-signer.sh <apksigner> <apk>...
set -euo pipefail

# SHA-256 of the project release key's certificate, as apksigner prints it.
EXPECTED=137dcb3d4ce6e85cafffcb166f73b73125089d6e4b71d7e3e5422ddc9d33a72c

apksigner="${1:?usage: verify-apk-signer.sh <apksigner> <apk>...}"
shift
[ "$#" -gt 0 ] || { echo "verify-apk-signer.sh: no APK given" >&2; exit 2; }
for apk in "$@"; do
  certs="$("$apksigner" verify --print-certs "$apk")"
  # apksigner prints "Signer #1 certificate SHA-256 digest: …" or, from
  # build-tools 37, "V2 Signer: certificate SHA-256 digest: …" per scheme.
  digests="$(printf '%s\n' "$certs" | sed -n -E 's/^(Signer #[0-9]+|V[0-9]+ Signer:) certificate SHA-256 digest: //p' | sort -u)"
  if [ "$digests" != "$EXPECTED" ]; then
    echo "$apk is not signed by the project release key alone (expected $EXPECTED, found: ${digests:-none})." >&2
    exit 1
  fi
  echo "$apk: signed by the project release key ($EXPECTED)."
done
