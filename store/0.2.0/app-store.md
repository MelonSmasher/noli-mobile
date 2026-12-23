# App Store text for Noli Mobile 0.2.0

The text of the 0.2.0 submission of 2026-12-23. Each field is in a text block to paste as is, with its App Store Connect limit and its current length.

## Name (30 characters, 11)

```text
Noli Mobile
```

## Subtitle (30 characters, 24)

```text
Steer your coding agents
```

## Promotional text (170 characters, 170)

Can be changed without a new version.

```text
Follow and steer the coding agents on your own Noli machines. Noli Mobile connects only to the Noli machines you pair, over your own Tailscale network, with no telemetry.
```

## Keywords (100 bytes, 94)

Commas, with no space after them. No other apps' or companies' names, as App Review guideline 2.3.7 asks.

```text
coding agent,AI agent,developer,remote,terminal,pull request,git,diff,code review,tailnet,mesh
```

## Description (4,000 characters, 2025)

```text
Noli Mobile is the phone app for Noli. Follow and steer the coding agents on your own Noli machines from your iPhone or iPad: read a thread as it runs, answer an approval, start new work and review what changed.

YOUR MACHINES, YOUR NETWORK
• Noli Mobile connects only to the Noli machines you pair with it. It reaches them over Noli Mesh, a Tailscale node inside the app, on your own tailnet.
• You pair a machine by picking it or scanning the code it shows. Both devices show the same emoji to compare, and the machine approves the phone with Full control or Chat only.
• Nothing passes through a server run by the developer. There are no accounts with the developer, and no analytics, crash reporting, advertising or tracking.

IN THE APP
• Threads: follow a run live, send a follow-up, attach images and files, and pick a model, with Auto for a new thread and Plan first.
• Approvals: answer an agent's tool and Docker requests from the thread, and take back a thread's Docker access.
• Share links, text, images and files from other apps to start a new thread.
• Changes: review diffs, commit, push and open pull requests.
• Pull requests, issues, scheduled tasks, usage and a terminal for each machine.
• Dictation on the phone (iOS 26 or later, on a supported device and language) or on a paired machine you choose. Read aloud too.

THEMES AND RADIO
• Noli's themes, with Day and night, which follows daylight for your time zone.
• VS Code colour themes from Open VSX. The app contacts Open VSX only when you search or install.
• Radio, in Settings › Labs: internet radio that keeps playing in the background while you work. It's off until you turn it on, and nothing is contacted while it's off.

WHAT YOU NEED
• Noli 0.2 or later on the machine: the desktop app, or the noli command on a server, with Noli Mesh on.
• A Tailscale account, the same one the machine uses.

Noli Mobile is open source, under the MIT licence: github.com/MelonSmasher/noli-mobile
Privacy policy: melonsmasher.github.io/noli-mobile/privacy/
```

## What's new in 0.2.0 (4,000 characters, 751)

```text
Noli Mobile 0.2 is rebuilt for Noli 0.2.

- Noli Mesh: pair a machine by picking it or scanning the code it shows, compare the emoji, and approve the phone on the machine with Full control or Chat only.
- Threads, changes, pull requests, issues, tasks and a terminal.
- Noli's features: Auto models, Plan first, accounts and routing, thread references, and Docker approvals.
- iPad support.
- Noli's look, with its themes, Day and night, and VS Code themes from Open VSX.
- Radio, off until you turn it on in Settings › Labs.
- Dictation on the phone (iOS 26 or later, on a supported device and language) or on a paired machine you choose.

It needs Noli 0.2 or later on the machine. 0.2 starts fresh: sign in to Tailscale and pair each machine again.
```

## URLs

- Support URL: https://melonsmasher.github.io/noli-mobile/support/
- Privacy policy URL: https://melonsmasher.github.io/noli-mobile/privacy/
- Marketing URL (optional): https://github.com/MelonSmasher/noli-mobile

## App Review notes (4,000 characters, 2968)

They go with a screen recording of the radio playing on the Home Screen of a physical device, which guideline 2.5.4 asks for with every submission. The recording is attached in App Store Connect and isn't in this repository, because it shows a personal device.

```text
Version 0.2.0 replaces 0.1.2. It answers the two points raised on 0.1.2.

1. BACKGROUND AUDIO (guideline 2.5.4)
The app has an internet radio player, and the audio background mode is for it. Music keeps playing on the Home Screen, in other apps and while the phone is locked, with Lock Screen and Control Center controls. The radio is off by default, so it is easy to miss. It needs no account and no paired computer:
1. Open the app and tap Not now on the welcome screen.
2. Tap Settings, then Labs. If Settings opens on the Noli Mesh page, tap Back to see the list.
3. Turn on Radio, then tap Open the player.
4. Tap Play radio. Music starts within a few seconds. The player's own volume starts at 25%, so raise it if it sounds quiet.
5. Go to the Home Screen, or lock the device. The music continues.
The attached screen recording shows this on a physical iPad (9th generation). Playback starts at 0:35, and from 0:53 the Home Screen is showing while the music continues.
Read aloud, which speaks an agent's reply, can also continue in the background. The app never plays silent audio to stay alive, and its connection to the user's computers is suspended shortly after it leaves the foreground.

2. NO VPN FEATURES (answered December 5)
The app does not use the Network Extension framework, has no Network Extension or Personal VPN entitlement and installs no VPN configuration. It never routes, inspects or filters traffic from the device or other apps. It includes Tailscale's open-source networking library, which contains WireGuard, only to open encrypted connections from the app itself to computers the user owns and has paired.
I collect no user data: no accounts with me, no analytics, crash reporting, advertising or tracking, and no server of mine. Tailscale's coordination service receives the device's node name, public keys, OS version and network addresses so it can reach the user's computers. Nothing else is shared through that connection. Privacy policy: https://melonsmasher.github.io/noli-mobile/privacy/

WHAT THE APP DOES
Noli Mobile controls the user's own computers running Noli (https://github.com/MelonSmasher/noli), an open-source app for coding agents. It shows the agents' threads, answers their approval requests and reviews their changes. There is nothing to purchase.

TO TRY IT WITH A COMPUTER
1. On an Apple silicon Mac, install Noli 0.2 (the .dmg): https://github.com/MelonSmasher/noli/releases/tag/qa-0.2.0-nightly.20261221.7
2. In Noli, open Settings > Environments > Noli Mesh, turn it on and sign in to Tailscale. A free account works.
3. In Noli Mobile, tap Get started, then Sign in to Tailscale with the same account.
4. Tap Pair next to the Mac, check that both show the same emoji, approve the phone on the Mac, then tap Confirm on the phone.
Noli 0.1 does not work with this version.

ENCRYPTION
The app's embedded Tailscale node uses WireGuard, and its local cache uses SQLCipher. The app is not distributed in France.
```
