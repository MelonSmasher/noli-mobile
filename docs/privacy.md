---
title: Privacy policy
permalink: /privacy/
---

# Noli Mobile privacy policy

Effective 19 December 2026, for Noli Mobile 0.2.0 and later.

Noli Mobile is an open-source app ([source](https://github.com/MelonSmasher/noli-mobile), MIT licence) for controlling your own Noli machines from your phone. This policy covers the iOS and Android apps.

## The short version

- The developer collects no data about you. There are no accounts with the developer, and no analytics, crash reporting, advertising or tracking in the app. The developer runs no server for the app. (If you share crash data with Apple or Google in your phone's settings, they may pass the app's crash reports to the developer, under their own policies.)
- Your threads, prompts, files and terminal sessions travel only between your phone and the Noli machines you pair, encrypted end to end over your own Tailscale network.
- A few optional features contact other services. Each is described below, and none of them is used until you turn it on or start it. Web pages and apps that an agent or a machine shows you in a thread can load what they name, as they do in the desktop app.

## Your Noli machines

The app connects only to machines you pair with it. Pairing needs approval on the machine itself, and the phone offers the machine its name (your device's name) so you can tell which phone is asking. Everything the app shows (threads, messages, attachments, changes, tasks, usage, terminal output) comes from those machines. Everything you send goes to them over WireGuard-encrypted connections. Nothing passes through a server run by the developer.

What a machine does with what you send (which agents and providers it runs, and what they contact) is set on that machine, as in the Noli desktop app.

## Tailscale

Noli Mobile runs its own Tailscale node inside the app (no system VPN) to reach your machines. Like any Tailscale device, it shares the following with Tailscale:

- **Sign-in:** you sign in to your own Tailscale account in the browser, with Tailscale and the identity provider you choose there.
- **Coordination server** (`controlplane.tailscale.com`): the node's name, its node and machine keys, the phone's OS and version, and the network addresses it can be reached at. The server sends back your tailnet's map of devices.
- **Relays:** when no direct path to a machine exists, Tailscale's DERP relays carry the traffic. It stays end-to-end encrypted and Tailscale cannot read it, but the relays see node keys, IP addresses and the timing of packets.
- **Connectivity checks:** STUN requests to Tailscale's servers, which learn the phone's public address.
- **Your router:** not Tailscale, but its client's doing. Once Noli Mesh is on, the app may ask your local router (by NAT-PMP) for its public address and to open a UDP port for the phone, so your machines can reach it directly. The request stays on your local network.
- **Logs:** the app turns off Tailscale's client log uploads. It refuses to join a tailnet that requires network flow logs, because those need log uploads.

Tailscale's handling of this data is covered by [Tailscale's privacy policy](https://tailscale.com/privacy-policy).

## Optional features

**Radio** (Settings › Labs). Off until you turn it on, and nothing is contacted while it's off. Once it's on, the app connects directly to these hosts as you use it, including station searches before anything plays:

- the station's stream host (for example `stream.nightride.fm`), for the audio;
- `*.api.radio-browser.info`, for station search;
- `stream.nightride.fm` and `media01.gamingnow.net`, for the track playing;
- `itunes.apple.com` and `musicbrainz.org`, for artist links.

These requests carry no cookies or credentials, and nothing about your threads or machines.

**Themes** (Settings › Appearance). Searching for or installing a VS Code theme contacts [Open VSX](https://open-vsx.org) (`open-vsx.org`, and `openvsx.eclipsecontent.org` for the download) with your search and the theme you choose.

**Dictation** (Settings › Voice). You choose where dictation runs:

- **On the phone,** on iOS 26 or later, where the phone and the language support it. The first time you dictate in a language, the phone downloads Apple's speech model for it from Apple, unless it is already on the phone.
- **On a paired machine.** The app asks before it sends microphone audio there, and your recordings go to that machine over Noli Mesh.
- **With a speech service, through a paired machine.** If you pick one in Settings › Voice (the app names the company and asks first), your recordings go to the machine, which sends them to that service with the machine's API key.

On earlier iOS versions and on Android, the phone has no recognizer of its own, so dictation stays off until you choose a machine. The phone never sends audio to a speech service directly. The microphone is used only while you dictate.

**Read aloud** (Settings › Voice › Advanced). It uses a voice installed on the phone (on Android, only voices that work offline), or a paired machine. If you pick a voice service, the app names the company and asks first; the replies you play are then sent to it through the machine, with the machine's API key.

**Sign-ins.** Signing a machine in to a service from the phone (a provider such as OpenRouter, an MCP server or a code forge) opens that service's sign-in in your browser. What it issues is kept on the machine.

**Links and web content.**

- A link opens, in your browser or the app it belongs to, only when you choose to open it.
- Images in replies, pull requests, issues and Markdown previews are loaded only from your paired machines. An image from anywhere else shows as its link, because loading it would tell that host you read the page.
- Pull requests and issues show initials, not avatars from the forge.
- Web pages, file previews and MCP apps that an agent or a machine shows you load what their content asks for, as they do in the desktop app.

## On your phone

- The phone's identity key is protected by the iOS Keychain or the Android Keystore.
- Cached threads, drafts and attachments stay in the app's private storage, and the cache database is encrypted. Theme, radio and voice settings are stored locally.
- The app's data is excluded from iCloud and Android cloud backups, and from Android's device-to-device transfer.
- Items you share to Noli from other apps wait on the phone until Noli opens them as a draft.

The app asks for these permissions, each only when a feature first needs it:

- **Camera:** to scan a machine's pairing code or take a photo to attach.
- **Microphone:** for dictation.
- **Photos, add only (iOS):** to save an image or video you choose to your photo library.
- **Local network (iOS):** to connect directly to your machines on the same network.

On Android the app also holds permissions that need no prompt: network access (`INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`); `WAKE_LOCK` and a media-playback foreground service, to keep the radio and read aloud playing in the background; `MODIFY_AUDIO_SETTINGS`, for recording and playback; `VIBRATE`, for haptic feedback; and `USE_BIOMETRIC` and `USE_FINGERPRINT`, which its secure-storage library declares but the app never uses. It blocks the ones its libraries declare for features it doesn't use, such as shared storage and Google Play's install referrer.

## Deleting your data

- Uninstalling the app deletes its data from the phone. iOS may keep some of the app's Keychain items after it is deleted: the keys that encrypted that data, and small records such as the list of paired machines and the dictation setting. They stay on the phone, are never sent anywhere, and go when the phone is erased.
- In the app, Settings › Noli Mesh › **Reset this phone's identity** deletes the phone's keys, every pairing and the Tailscale sign-in.
- To remove the phone's access from a machine, revoke it there: in the Noli desktop app under Settings › Environments › Noli Mesh, or on a server with `noli mesh revoke <device id>` (`noli mesh status` lists the devices). Then remove the phone's node in the Tailscale admin console.

## Children

The app is a tool for managing your own computers and is not directed to children.

## Changes

Changes to this policy are published on this page with a new effective date. Earlier versions are in the [repository history](https://github.com/MelonSmasher/noli-mobile/commits/master/docs/privacy.md).

## Contact

[contact@noli.codes](mailto:contact@noli.codes), or [open an issue](https://github.com/MelonSmasher/noli-mobile/issues).
