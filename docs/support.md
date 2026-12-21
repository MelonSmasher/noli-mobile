---
title: Support
permalink: /support/
---

# Noli Mobile support

Noli Mobile controls the Noli machines you pair with it: threads, agents, changes, pull requests and issues, tasks and a terminal. It connects over your own Tailscale network, through Noli Mesh.

## Getting started

1. Run [Noli](https://github.com/MelonSmasher/noli/releases) 0.2 on the machine: the desktop app, or the `noli` command on a server, kept running as a service (`noli service install`). Turn Noli Mesh on: in the desktop app under Settings › Environments › Noli Mesh, or with `noli mesh login` on a server once the service runs.
2. Open Noli Mobile and choose **Get started**, then **Sign in to Tailscale**. Sign in in the browser with the account your machine uses, then come back to the app.
3. Pick the machine: choose **Pair** next to it, or **Scan a pairing code** and scan the code the desktop app shows under Settings › Environments › Noli Mesh › Pair a phone › **Show code**.
4. Approve the phone on the machine, but only if both devices show the same emoji in the same order:
   - in the desktop app, the request opens by itself ("… wants to use this machine"). Choose what the phone may do, **Full control** or **Chat only**, then **They match, approve**;
   - on a server, `noli mesh status` lists the request with its id and emoji. Run `noli mesh approve <request id>`, with `--chat-only` to keep the phone to chats.
5. Back on the phone, confirm that the emoji match and choose **Confirm**.

A phone with full control acts as the machine's own user, so pair only phones you control. To pair another machine later, open Settings › Noli Mesh › **Pair another machine**.

## Using the app

- **Settings › Noli Mesh:** the machines this phone is paired with. **Forget** removes one from the phone, but the machine still lets the phone in until you revoke it there; **Turn off Noli Mesh** disconnects the phone; **Reset this phone's identity** deletes its keys, every pairing and the Tailscale sign-in.
- **Settings › Voice:** where dictation runs. On iOS 26 or later it can run on the phone; otherwise choose a paired machine. Read aloud is under **Advanced**.
- **Settings › Appearance:** themes, including VS Code themes from Open VSX.
- **Settings › Labs › Radio:** the radio, off until you turn it on.
- **Settings › About:** the app version, the privacy policy and this page.

On the machine, `noli mesh status` lists paired devices and pairing requests. `noli mesh access <device id> --full` or `--chat-only` changes what a device may do without pairing again, and `noli mesh reject <request id>` turns a request down.

## Getting help

- **Questions and bugs:** [open an issue](https://github.com/MelonSmasher/noli-mobile/issues). Include your phone model, its OS version, and the app version (Settings › About).
- **Email:** [contact@noli.codes](mailto:contact@noli.codes).
- **Security problems:** report them privately through [GitHub security advisories](https://github.com/MelonSmasher/noli-mobile/security/advisories/new), not in a public issue.

## Lost phone

Revoke the phone on each machine: in the Noli desktop app under Settings › Environments › Noli Mesh (**Revoke**), or on a server with `noli mesh revoke <device id>` (`noli mesh status` lists the devices). Then remove the phone's node in the Tailscale admin console.

See also the [privacy policy](privacy.md).
