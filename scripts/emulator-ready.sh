#!/usr/bin/env bash
# Wait until an Android emulator has booted: adb lists it as a device,
# sys.boot_completed is 1 and the package manager answers. Fails, rather than
# hanging until the job timeout, when that does not happen within
# EMULATOR_READY_TIMEOUT seconds (default 600): an emulator that never
# appears, never finishes booting or never starts its package manager. The
# whole wait is bounded by that deadline: each adb call gets at most the time
# left, and an answer that arrives after it does not count.
#
#   scripts/emulator-ready.sh <serial>
set -euo pipefail

serial="${1:?usage: emulator-ready.sh <serial>}"
limit="${EMULATOR_READY_TIMEOUT:-600}"
interval_ms="${EMULATOR_READY_INTERVAL_MS:-5000}"
adb="${ANDROID_HOME:+$ANDROID_HOME/platform-tools/}adb"
[ -x "$adb" ] || adb=adb
[ -n "${EPOCHREALTIME:-}" ] || { echo "emulator-ready.sh needs bash 5 or later" >&2; exit 2; }

# Wall clock in milliseconds (EPOCHREALTIME: seconds and microseconds).
now_ms() {
  local t="${EPOCHREALTIME/[.,]/}"
  echo $((10#$t / 1000))
}
start=$(now_ms)
deadline=$((start + limit * 1000))
# Milliseconds left before the deadline, at most $1 (0 once it has passed).
left_ms() {
  local left=$((deadline - $(now_ms)))
  [ "$left" -gt 0 ] || left=0
  [ "$left" -lt "$1" ] || left=$1
  echo "$left"
}
seconds() { printf '%d.%03d' $(($1 / 1000)) $(($1 % 1000)); }

# One adb call, bounded by the time left and by 20 s, so a wedged transport or
# a slow answer cannot carry the wait past the deadline.
probe() {
  local ms
  ms=$(left_ms 20000)
  [ "$ms" -gt 0 ] || return 1
  timeout "$(seconds "$ms")" "$adb" -s "$serial" "$@" 2>/dev/null | tr -d '\r'
}

# The failure message reports the last answers that came in before the deadline.
state="" booted=""
while [ "$(left_ms 1)" -gt 0 ]; do
  answer="$(probe get-state || true)"
  [ "$(left_ms 1)" -gt 0 ] || break
  state="$answer"
  if [ "$state" = device ]; then
    answer="$(probe shell getprop sys.boot_completed || true)"
    [ "$(left_ms 1)" -gt 0 ] || break
    booted="$answer"
    if [ "$booted" = 1 ] && probe shell pm path android | grep -q '^package:' &&
      [ "$(left_ms 1)" -gt 0 ]; then
      echo "$serial booted after $((($(now_ms) - start) / 1000))s."
      exit 0
    fi
  fi
  pause=$(left_ms "$interval_ms")
  [ "$pause" -gt 0 ] && sleep "$(seconds "$pause")"
done
echo "$serial did not boot within ${limit}s (adb state: ${state:-none}, sys.boot_completed: ${booted:-unset})." >&2
exit 1
