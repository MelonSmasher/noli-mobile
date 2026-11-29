#!/usr/bin/env bash
# Prepares the Linux runner to host an x86_64 Android emulator: KVM opened to
# the runner user (the emulator needs hardware acceleration) and the shared
# libraries the headless emulator loads.
set -euo pipefail

test -e /dev/kvm || { echo "this runner has no /dev/kvm; the emulator needs KVM"; exit 1; }
# The runner is ephemeral, so open KVM directly: a udev rule applies
# asynchronously and can still be pending when the emulator starts.
sudo chmod 0666 /dev/kvm
test -w /dev/kvm || { echo "/dev/kvm is not writable on this runner; the emulator needs KVM"; exit 1; }
sudo apt-get update -qq
sudo apt-get install -qq -y --no-install-recommends libpulse0 libnss3 libxcomposite1 libxcursor1 libxi6 libxtst6 libgbm1 libasound2t64 > /dev/null
