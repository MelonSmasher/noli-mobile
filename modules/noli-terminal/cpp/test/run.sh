#!/usr/bin/env bash
# Builds and runs the TerminalCore host test against a host libghostty-vt:
#   bun scripts/libghostty-vt.ts build apple --out "$(mktemp -d)" --macos DIR
#   LIBGHOSTTY_VT_DIR=DIR modules/noli-terminal/cpp/test/run.sh
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
lib="${LIBGHOSTTY_VT_DIR:?set LIBGHOSTTY_VT_DIR to a directory with libghostty-vt.a and include/}"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
clang++ -std=c++20 -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined \
  -I"$lib/include" "$here/core_test.cpp" "$here/../TerminalCore.cpp" "$lib/libghostty-vt.a" \
  -o "$out/core_test"
"$out/core_test"
