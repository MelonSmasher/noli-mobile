#!/usr/bin/env bash
# Turns an annotated tag's message (on stdin) into release notes (on
# stdout): the title line and the blank lines after it go, as does the
# signature block Git appends to a signed tag (PGP, X.509 or SSH). Fails
# when nothing is left, so a release never goes out without notes.
#
#   gh api repos/<owner>/<repo>/git/tags/<sha> --jq .message | release-notes.sh
set -euo pipefail

notes="$(sed -E '/^-----BEGIN (PGP SIGNATURE|PGP MESSAGE|SIGNED MESSAGE|SSH SIGNATURE)-----$/,$d' | sed -e '1d' -e '/./,$!d')"
if [ -z "${notes//[[:space:]]/}" ]; then
  echo "release-notes.sh: the tag message has no notes after its title" >&2
  exit 1
fi
printf '%s\n' "$notes"
