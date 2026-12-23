# Store assets for Noli Mobile 0.2.0

Screenshots and store text for the 0.2.0 listings on the App Store and Google Play.

- [`app-store.md`](app-store.md): name, subtitle, promotional text, keywords, description, What's new, URLs and the App Review notes.
- [`google-play.md`](google-play.md): app name, short and full descriptions, release notes, URLs and the foreground service declaration.
- [`feature-graphic.png`](feature-graphic.png): Google Play's feature graphic, 1024 × 500.
- [`screenshots/`](screenshots/): six screens for each required size.

This folder sits outside `docs/` on purpose: `docs/` is the published GitHub Pages site.

## Screenshots

| Folder           | Device                          | Size (px)   | Store slot                                             |
| ---------------- | ------------------------------- | ----------- | ------------------------------------------------------ |
| `ios-6.9/`       | iPhone 17 Pro Max simulator     | 1320 × 2868 | App Store, 6.9" iPhone                                 |
| `ios-6.5/`       | iPhone 11 Pro Max simulator     | 1242 × 2688 | App Store, 6.5" iPhone                                 |
| `ipad-13/`       | iPad Pro 13-inch (M5) simulator | 2064 × 2752 | App Store, 13" iPad (required: 0.2 keeps iPad support) |
| `android-phone/` | Pixel emulator, Android 16      | 1080 × 2160 | Google Play, phone                                     |

Each folder has the same six screens, numbered in the order to upload them:

| File               | Shows                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1-home.png`       | Home: threads from three projects on a paired machine, an approval waiting, and one thread working (on Android, under the folded Working section)   |
| `2-thread.png`     | A thread while its agent works: an earlier turn, the run's tool summary ("Changed 3 files and ran 1 command") and the reply streaming in, with Stop |
| `3-approval.png`   | A command approval in a thread: the command, the agent's reason, and Allow once, Allow session or Decline                                           |
| `4-pairing.png`    | Pairing a machine over Noli Mesh: the 11 comparison emoji, the countdown, and where to approve the phone on the machine                             |
| `5-radio.png`      | Radio (Settings › Labs): the player and its stations                                                                                                |
| `6-appearance.png` | Settings › Appearance: System, Day and night, Light and Dark, and the themes                                                                        |

All of them use the dark appearance and the default Evergruv theme.

## How they were made

- **Builds.** Release builds of staging at 2ef4ff4, the app as it stands for 0.2.0, not debug builds:
  - iOS: Release simulator builds, ad-hoc signed;
  - Android: the production variant's release APK, signed with a throwaway key.
- **Demo data.** The machine, its projects and threads are neutral demo data, served by a local patch that was never committed:
  - one machine, "studio", with the projects harbor, field-notes and tidepool;
  - nine threads, one of them working and one waiting on an approval;
  - two more machines, "build-box" and "laptop", to pair with;
  - the phone is named "iPhone", "iPad" or "Pixel";
  - the ids on screen are made up: the pairing request id `a7f3c9e2` and the phone's id, which shows dimmed behind the iPad's pairing sheet.

  The patch stands in for the machine's connection and for the Noli Mesh node, so no real machine, tailnet, hostname, path, person or account appears.

- **Status bars.** Full Wi-Fi, full battery, and one clock per set, pinned just after its latest message: `simctl status_bar` on iOS, SystemUI demo mode on Android.
- **Radio.** The player is shown stopped. While a station plays, it names the artist of the track playing, a real person.
- **Image files.** 24-bit PNGs, with no alpha channel and no text or EXIF metadata. Both stores refuse alpha.
- **Android's 2 : 1.** Google Play allows a long side of at most twice the short side, and the emulator's 1080 × 2400 is 2.2 : 1. So the screens were taken with the display set to 1080 × 2160 (`wm size`), uncropped, pairing included.

- **Feature graphic.** Noli's wordmark in the Evergruv colours, with the mark's dots running in from the left, beside the approval card from `android-phone/3-approval.png`. The type is Inter, as in the app.

## Before uploading

- The 6.9" set is the one App Store Connect scales down for smaller iPhones. The 6.5" set is here because it was asked for. The 6.1" and 6.3" slot already held older screenshots, so it took the 6.9" set resized to 1206 × 2622.
- The iPad set shows the split view the app uses on iPad: the thread list beside the open thread, or beside an empty page on Home. iPadOS draws its window-resize grip in the bottom-right corner.
- Not made here: App Store app previews (video, optional) and tablet screenshots for Play (optional).
