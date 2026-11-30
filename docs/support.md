---
title: Support
permalink: /support/
---

# Noli Mobile support

Noli Mobile controls the Noli machines you pair with it: threads, agents, changes, tasks and a terminal. It connects over your own Tailscale network.

## Getting started

1. Run [Noli](https://github.com/MelonSmasher/noli/releases) 0.1.0 (the desktop app or `noli-server`) on the machine, with Noli Mesh enabled.
2. In the app, sign in to Noli Mesh and pick the machine, either from the discovered list or by scanning the QR code from `noli-server mesh hint`. Then compare the emoji shown on both devices.
3. Approve the request on the machine: **Approve controller** in the desktop app's Mesh settings, or `noli-server mesh approve <request id>` for a headless server.

A paired phone acts as the machine's own user, so pair only phones you control.

## Getting help

- **Questions and bugs:** [open an issue](https://github.com/MelonSmasher/noli-mobile/issues). Include your phone model, its OS version, and the app version (Settings → About).
- **Email:** [contact@noli.codes](mailto:contact@noli.codes).
- **Security problems:** report them privately through [GitHub security advisories](https://github.com/MelonSmasher/noli-mobile/security/advisories/new), not in a public issue.

## Lost phone

Revoke the phone on each machine: in the Noli desktop app under Settings → Mesh, or on a headless server with `noli-server mesh revoke <controller id>` (`noli-server mesh status` lists the controllers). Then remove the phone's node in the Tailscale admin console.

See also the [privacy policy](../privacy/).
