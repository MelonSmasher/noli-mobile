#!/usr/bin/env bash
# Fails unless every APK or Android App Bundle given is signed by exactly one
# signer: the project release key. A wrong keystore secret therefore fails the
# build instead of publishing an APK that cannot update an installed one, or
# uploading a bundle Play rejects for its upload key.
#
#   APKSIGNER=<apksigner> .github/scripts/verify-release-signer.sh <apk|aab>...
#
# APKs are checked with apksigner (APKSIGNER, needed only for APKs). App
# bundles carry a JAR (v1) signature, which apksigner does not read:
# jarsigner (from the JDK on PATH) verifies
# every entry's digest, then keytool lists the signers' certificates.
set -euo pipefail

# SHA-256 of the project release key's certificate, as apksigner prints it. A dry run checks its
# throwaway key's instead, by setting EXPECTED_SIGNER_SHA256.
PROJECT=137dcb3d4ce6e85cafffcb166f73b73125089d6e4b71d7e3e5422ddc9d33a72c
EXPECTED="${EXPECTED_SIGNER_SHA256:-$PROJECT}"
if [ "$EXPECTED" = "$PROJECT" ]; then KEY="the project release key"; else KEY="the expected key"; fi

[ "$#" -gt 0 ] || { echo "usage: APKSIGNER=<apksigner> verify-release-signer.sh <apk|aab>..." >&2; exit 2; }

apk_digests() {
  local certs
  certs="$("${APKSIGNER:?APKSIGNER must name apksigner to verify an APK}" verify --print-certs "$1")"
  # apksigner prints "Signer #1 certificate SHA-256 digest: …" or, from
  # build-tools 37, "V2 Signer: …" or "V3.0 Signer: certificate SHA-256 digest: …" per scheme.
  printf '%s\n' "$certs" | sed -n -E 's/^(Signer #[0-9]+|V[0-9.]+ Signer:) certificate SHA-256 digest: //p' | sort -u
}

aab_digests() {
  local verification certs
  # jarsigner exits non-zero on a digest mismatch but zero for an unsigned
  # jar, and -strict would also fail the (expected) self-signed certificate,
  # so its report is checked instead: verified, with no unsigned entries.
  # The report is read from a here-string, not piped from printf: grep -q
  # exits at its first match, and with pipefail the writer's broken pipe on
  # a long report (an App Bundle lists thousands of entries) failed the match.
  verification="$(jarsigner -verify "$1")"
  if ! grep -qx 'jar verified.' <<<"$verification"; then
    printf '%s\n' "$verification" >&2
    return 0
  fi
  if grep -q 'unsigned entries' <<<"$verification"; then
    printf '%s\n' "$verification" >&2
    return 0
  fi
  certs="$(keytool -printcert -jarfile "$1")"
  # One "SHA256: AA:BB:…" fingerprint per signer certificate.
  printf '%s\n' "$certs" | sed -n -E 's/^[[:space:]]*SHA256: ([0-9A-F:]+)$/\1/p' | tr -d : | tr 'A-F' 'a-f' | sort -u
}

for file in "$@"; do
  case "$file" in
    *.apk) digests="$(apk_digests "$file")" ;;
    *.aab) digests="$(aab_digests "$file")" ;;
    *) echo "verify-release-signer.sh: $file is neither an APK nor an AAB" >&2; exit 2 ;;
  esac
  if [ "$digests" != "$EXPECTED" ]; then
    echo "$file is not signed by $KEY alone (expected $EXPECTED, found: ${digests:-none})." >&2
    exit 1
  fi
  echo "$file: signed by $KEY ($EXPECTED)."
done
