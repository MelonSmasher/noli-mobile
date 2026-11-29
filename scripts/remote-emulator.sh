#!/usr/bin/env bash
# Drive an Android emulator on a remote Linux host with KVM over ssh, so the
# emulator's load stays off the development machine. README: Remote Android emulator.
#
#   NOLI_EMULATOR_HOST=<ssh host> scripts/remote-emulator.sh start|tunnel|connect|stop|status
#
# Env: NOLI_EMULATOR_HOST (required, any ssh destination), NOLI_EMULATOR_AVD
# (default nm-pixel, an x86_64 AVD on the host), NOLI_EMULATOR_SDK (Android
# SDK path on the host; default: the host's $ANDROID_HOME, else ~/Android/Sdk), NOLI_EMULATOR_LOCAL_PORT
# (default 15555). The emulator listens on the host's loopback (console 5554,
# adb 5555); only the ssh tunnel exposes it here.
set -euo pipefail

host="${NOLI_EMULATOR_HOST:?set NOLI_EMULATOR_HOST to the ssh host that runs the emulator}"
avd="${NOLI_EMULATOR_AVD:-nm-pixel}"
local_port="${NOLI_EMULATOR_LOCAL_PORT:-15555}"
serial="127.0.0.1:${local_port}"
# Expanded on the host. Kept in a single-quoted default: inside "${VAR:-...}"
# the first `}` closes the expansion, which left a stray `}` on a set
# NOLI_EMULATOR_SDK.
host_default_sdk='${ANDROID_HOME:-$HOME/Android/Sdk}'
sdk_expr="${NOLI_EMULATOR_SDK:-$host_default_sdk}"
adb="${ANDROID_HOME:+$ANDROID_HOME/platform-tools/}adb"

remote() { ssh -o BatchMode=yes "$host" "bash -lc $(printf '%q' "$1")"; }

# The remote script travels as the argument of `bash -lc`, so a plain
# `pgrep -f 'qemu-system.*'` matches that shell's own command line and reports
# an emulator that is not running. The bracket expression matches qemu's
# command line but not its own text.
find_emulator="pgrep -f '[q]emu-system.*-avd $avd'"

case "${1:-}" in
  start)
    remote "test -w /dev/kvm || { echo 'no /dev/kvm on host'; exit 1; }
      $find_emulator >/dev/null && { echo 'already running'; exit 0; }
      nohup \"$sdk_expr/emulator/emulator\" -avd '$avd' -port 5554 -no-window -no-audio \
        -no-boot-anim -no-snapshot-save -gpu swiftshader_indirect -accel on > /tmp/noli-emulator-$avd.log 2>&1 &
      \"$sdk_expr/platform-tools/adb\" -s emulator-5554 wait-for-device
      until [ \"\$(\"$sdk_expr/platform-tools/adb\" -s emulator-5554 shell getprop sys.boot_completed | tr -d '\r')\" = 1 ]; do sleep 5; done
      echo booted"
    ;;
  tunnel)
    # Foreground; run it in its own terminal or as a background service.
    exec ssh -N -o BatchMode=yes -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes \
      -L "127.0.0.1:${local_port}:127.0.0.1:5555" "$host"
    ;;
  connect)
    "$adb" connect "$serial"
    "$adb" -s "$serial" wait-for-device
    echo "adb serial: $serial (maestro --device $serial ...)"
    ;;
  stop)
    "$adb" disconnect "$serial" >/dev/null 2>&1 || true
    remote "\"$sdk_expr/platform-tools/adb\" -s emulator-5554 emu kill"
    ;;
  status)
    remote "pids=\$($find_emulator) && ps -o pid=,args= -p \"\$(echo \$pids | tr ' ' ,)\" | cut -c1-200 || echo 'not running'"
    "$adb" devices | grep -F "$serial" || echo "$serial not connected"
    ;;
  *)
    echo "usage: NOLI_EMULATOR_HOST=<ssh host> $0 start|tunnel|connect|stop|status" >&2
    exit 1
    ;;
esac
