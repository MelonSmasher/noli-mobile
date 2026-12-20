#!/usr/bin/env bash
# Makes a throwaway release keystore and prints the exports that point a release build at it:
#
#   eval "$(.github/scripts/throwaway-keystore.sh)"
#
# For release builds that are only checked or run on an emulator: CI's builds without the project
# key, and local ones. An app signed with it can't update a project-key install, or the reverse,
# so it never goes to a phone that has the store app. The key lasts two days; the keystore is
# written to RUNNER_TEMP, or a new temporary directory, never the checkout.
set -euo pipefail
umask 077

dir="${RUNNER_TEMP:-$(mktemp -d)}"
keystore="$dir/throwaway-release.keystore"
rm -f "$keystore"
password="$(head -c 24 /dev/urandom | base64 | tr -d '/+=')"
alias=noli-throwaway
keytool -genkeypair -noprompt -keystore "$keystore" -storetype PKCS12 \
  -storepass "$password" -alias "$alias" -keyalg RSA -keysize 4096 -validity 2 \
  -dname "CN=Noli Mobile throwaway ${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-0}" >&2
printf 'export NOLI_ANDROID_KEYSTORE=%q\n' "$keystore"
printf 'export NOLI_ANDROID_KEYSTORE_PASSWORD=%q\n' "$password"
printf 'export NOLI_ANDROID_KEY_PASSWORD=%q\n' "$password"
printf 'export NOLI_ANDROID_KEY_ALIAS=%q\n' "$alias"
