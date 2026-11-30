---
title: Privacy policy
permalink: /privacy/
---

# Noli Mobile privacy policy

Effective 30 November 2026.

Noli Mobile is an open-source app ([source](https://github.com/MelonSmasher/noli-mobile), MIT licence) for controlling your own Noli machines from your phone. This policy covers the iOS and Android apps.

## The short version

- The developer collects no data about you. There are no accounts with the developer, and no analytics, crash reporting, advertising or tracking. The developer runs no server for the app.
- Your threads, prompts, files and terminal sessions travel only between your phone and the Noli machines you pair, encrypted end to end over your own Tailscale network.
- A few optional features contact other services. Each is described below, and none of them is used until you turn it on.

## Your Noli machines

The app connects only to machines you pair with it. Pairing needs approval on the machine itself. Everything the app shows (threads, messages, attachments, changes, tasks, usage, terminal output) comes from those machines. Everything you send goes to them over WireGuard-encrypted connections. Nothing passes through a server run by the developer.

## Tailscale

Noli Mobile runs its own Tailscale node inside the app (no system VPN) to reach your machines. Like any Tailscale device, it shares the following with Tailscale:

- **Sign-in:** you sign in to your own Tailscale account in the browser, with Tailscale and the identity provider you choose there.
- **Coordination server** (`controlplane.tailscale.com`): the node's name (`noli-` followed by your device's name), its node and machine keys, the phone's OS and version, and the network addresses it can be reached at. The server sends back your tailnet's map of devices.
- **Relays:** when no direct path to a machine exists, Tailscale's DERP relays carry the traffic. It stays end-to-end encrypted and Tailscale cannot read it, but the relays see node keys, IP addresses and the timing of packets.
- **Connectivity checks:** STUN requests to Tailscale's servers, which learn the phone's public address.
- **Logs:** the app turns off Tailscale's client log uploads. It refuses to join a tailnet that requires network flow logs, because those need log uploads.

Tailscale's handling of this data is covered by [Tailscale's privacy policy](https://tailscale.com/privacy-policy).

## Optional features

**Radio.** Off until you turn it on, and nothing is contacted while it's off. Once it's on, the app connects directly to these hosts as you use it, including station searches before anything plays:

- the station's stream host (for example `stream.nightride.fm`), for the audio;
- `*.api.radio-browser.info`, for station search;
- `stream.nightride.fm` and `media01.gamingnow.net`, for the track playing;
- `itunes.apple.com` and `musicbrainz.org`, for artist links.

These requests carry no cookies or credentials, and nothing about your threads or machines.

**Themes.** Browsing or installing a VS Code theme contacts [Open VSX](https://open-vsx.org) (`open-vsx.org`) with your search and the theme you choose.

**Dictation.** Speech is recognized on the device whenever your language allows. Some languages need a network speech service: Apple's on iOS, or on Android the phone's default speech recognition service (Google's on most phones). For those, the app asks first, separately for each language. Only if you accept is the audio of your dictation sent to that service, under its provider's privacy policy. The microphone is used only while you dictate.

## On your phone

- The phone's identity key is kept in the iOS Keychain or the Android Keystore.
- Cached threads, drafts and attachments stay in the app's private storage, and the cache database is encrypted. Theme and radio settings are stored locally.
- On Android, the app's data is excluded from cloud backups and device-to-device transfer.
- Items you share to Noli from other apps wait on the phone until Noli opens them as a draft.

The app asks for these permissions, each only when a feature first needs it:

- **Camera:** to attach a photo or scan a machine's pairing code.
- **Microphone and speech recognition:** for dictation.
- **Local network (iOS):** to connect directly to your machines on the same network.

On Android the app also holds permissions that need no prompt: network access (`INTERNET`, `ACCESS_NETWORK_STATE`); `WAKE_LOCK` and a media-playback foreground service, to keep the radio playing in the background; `VIBRATE`, for haptic feedback; and `USE_BIOMETRIC` and `USE_FINGERPRINT`, which its secure-storage library declares but the app never uses.

## Deleting your data

- Uninstalling the app deletes its data from the phone. iOS may keep the app's Keychain items after it is deleted: the keys that encrypted that data. Without the data they unlock nothing, and a reinstall replaces them instead of reusing them.
- To remove the phone's access, revoke it on each machine: in the Noli desktop app under Settings → Mesh, or on a headless server with `noli-server mesh revoke <controller id>` (`noli-server mesh status` lists the controllers). Then remove the phone's node in the Tailscale admin console.

## Children

The app is a tool for managing your own computers and is not directed to children.

## Changes

Changes to this policy are published on this page with a new effective date. Earlier versions are in the [repository history](https://github.com/MelonSmasher/noli-mobile/commits/master/docs/privacy.md).

## Contact

[contact@noli.codes](mailto:contact@noli.codes), or [open an issue](https://github.com/MelonSmasher/noli-mobile/issues).
