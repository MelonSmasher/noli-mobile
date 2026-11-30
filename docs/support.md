---
title: Support
permalink: /support/
---

# Noli Mobile support

Noli Mobile controls the Noli machines you pair with it: threads, agents, changes, tasks and a terminal. It connects over your own Tailscale network.

## Getting started

1. Install [Noli](https://github.com/MelonSmasher/noli) on a machine and turn on Noli Mesh there.
2. In Noli Mobile, sign in to Tailscale with the account that machine's tailnet uses.
3. Scan the machine's pairing code, then approve the phone on the machine: in the Noli desktop app, or with `noli-server mesh approve`.

## Getting help

- **Questions and bugs:** [open an issue](https://github.com/MelonSmasher/noli-mobile/issues). Include your phone model, its OS version, and the app version (Settings → About).
- **Email:** [contact@noli.codes](mailto:contact@noli.codes).
- **Security problems:** report them privately through [GitHub security advisories](https://github.com/MelonSmasher/noli-mobile/security/advisories/new), not in a public issue.

## Lost phone

Revoke the phone on each machine (in Noli under Settings → Connection, or with `noli-server mesh revoke`), then remove its node in the Tailscale admin console.

See also the [privacy policy](../privacy/).
