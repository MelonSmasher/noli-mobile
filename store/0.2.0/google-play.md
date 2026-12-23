# Google Play text for Noli Mobile 0.2.0

The text of the 0.2.0 listing. Each field is in a text block to paste as is, with its Play Console limit and its current length.

## App name (30 characters, 11)

```text
Noli Mobile
```

## Short description (80 characters, 77)

```text
Follow and steer the coding agents on your own Noli machines, over Tailscale.
```

## Full description (4,000 characters, 1954)

```text
Noli Mobile is the phone app for Noli. Follow and steer the coding agents on your own Noli machines from your Android phone: read a thread as it runs, answer an approval, start new work and review what changed.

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
• Dictation on a paired machine you choose. Read aloud too.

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

## Release notes for 0.2.0 (500 characters, 373)

```text
Noli Mobile 0.2 is rebuilt for Noli 0.2. Pair a machine by picking it or scanning its code, then approve the phone with Full control or Chat only. Threads, changes, pull requests, issues, tasks and a terminal. Noli's themes, Day and night, VS Code themes from Open VSX, and an opt-in radio. Needs Noli 0.2 or later on the machine. 0.2 starts fresh: pair each machine again.
```

## URLs

- Website: https://github.com/MelonSmasher/noli-mobile
- Privacy policy: https://melonsmasher.github.io/noli-mobile/privacy/
- Contact email: contact@noli.codes

## Foreground service declaration

Play Console, App content, Foreground service permissions. The app declares one type, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, for the radio and read aloud:

- Task: Media playback.
- Video: https://github.com/MelonSmasher/noli-mobile/releases/download/v0.2.0/noli-radio-background-android.mp4

The video shows the 0.2.0 release build on an emulator: the radio turned on in Settings › Labs and played, then the Home Screen, then the media controls in the notification shade. It is attached to the v0.2.0 release, so keep it there while the declaration links to it.

## Sign in details (reviewer instructions)

Play Console, App content, Sign in details. They name a Noli build that pairs with this version, so update them with each release:

```text
Noli Mobile controls the user's own computers running Noli (open source). It needs one, plus the user's own Tailscale account; nothing to buy. To try it: install Noli 0.2 from github.com/MelonSmasher/noli/releases/tag/qa-0.2.0-nightly.20261221.7, turn on Settings > Environments > Noli Mesh, then tap Get started in the app and pair. Radio needs no pairing: Settings > Labs. Demo (0.1, older look): https://github.com/MelonSmasher/noli-mobile/releases/download/v0.1.0/noli-mobile-reviewer-demo.mp4
```
