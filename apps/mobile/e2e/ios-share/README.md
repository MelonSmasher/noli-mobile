# iOS share-sheet harness

UI tests for Noli's iOS share extension (`plugins/share-extension/`), as a user meets it.

- **The host app** (`HostApp/`) opens the system share sheet with one kind of content.
- **The tests** (`UITests/`) pick Noli in the sheet and check what arrives in the app.

It runs unattended on a device or a simulator, so it can be repeated after any change to the share path. Nothing in the app's build refers to this folder, and it never ships.

## What it shares, and what it checks

The host app makes every fixture on the device at run time, so the repository holds no binary files. Every link, text and image carries the run's token, and every file name starts `noli-uitest-`.

| Test | Shared | Expected in Noli |
|---|---|---|
| `test01Link` | a web link | "Start a task" for what you shared; the link in the composer |
| `test02PlainText` | plain text | the text in the composer |
| `test03RichText` | RTF plus plain text, as Notes offers a selection | the plain text in the composer, not an .rtf file |
| `test04Screenshot` | a PNG | the image you shared; a `noli-uitest-screenshot.png` attachment |
| `test05HeicPhoto` | a HEIC stored rotated (EXIF orientation 6) with GPS | the image you shared; `noli-uitest-photo.jpg`, converted to JPEG |
| `test06Pdf` | a PDF | the file you shared; a `noli-uitest-document.pdf` attachment |
| `test07Folder` | a folder | no draft; "Could not import shared content" naming the folder |
| `test08TwoImages` | two PNGs at once | the 2 images you shared; both attachments |
| `test09SameLinkTwice` | the same link, shared twice | two separate shares, both imported |

Each test:
1. Checks the "Start a task" screen and its subtitle, which says how many images or files arrived.
2. Picks the project named by `NOLI_SHARE_PROJECT`. The share is then imported into that project's new-task composer, where the test checks the text and the attachment chips.
3. Clears the composer and backs out to Home. Nothing is sent, and no thread, machine or setting is touched.

Each test first backs Noli out of any open screen: a share that arrives while a new-task draft is open goes into that draft.

If a test fails partway, `tearDown` imports and clears any share of the run still pending. It discards a kept share that names `noli-uitest` files, and dismisses alerts. Each step attaches a screenshot to the result bundle.

To look at the app's sealed files after a test, run that test alone with `NOLI_SHARE_KEEP=1`. Then remove the attachments by hand, or run the test again without it.

The locked-device launch (§6.1) needs hands on the device, and is not covered here.

## Running it

XcodeGen generates the project from `project.yml`. The scripts do that when `xcodegen` is on the `PATH`.

**On a device** with the Noli build under test installed (the preview variant by default):

```sh
NOLI_SHARE_PROJECT="<a project on the paired machine>" \
  apps/mobile/e2e/ios-share/run-device.sh <device id> <team id>
```

Both targets (`codes.noli.mobile.share-harness` and its UI-test runner) have no entitlements, so automatic signing with the team's wildcard development profile covers them.

**On a simulator** with a Noli build and its extension installed:

```sh
NOLI_APP_BUNDLE_ID=codes.noli.mobile.dev NOLI_SHARE_TARGET="Noli Dev" NOLI_SHARE_ONLY=test05HeicPhoto \
  apps/mobile/e2e/ios-share/run-simulator.sh <simulator id>
```

A simulator has no paired machine, so without `NOLI_SHARE_PROJECT` a test stops after the "Start a task" check and leaves its share pending. Run one test at a time.

Settings for both scripts:

| Setting | Meaning |
|---|---|
| `NOLI_SHARE_PROJECT` | The project to import into (required on a device). |
| `NOLI_APP_BUNDLE_ID` | The Noli build under test (default `codes.noli.mobile.preview`). |
| `NOLI_SHARE_TARGET` | Its name in the share sheet (default "Noli Preview"). |
| `NOLI_SHARE_ONLY` | One test, for example `test05HeicPhoto`. |
| `NOLI_SHARE_KEEP=1` | Keep the imported attachments. |
| `RESULTS` | The `.xcresult` path (default `build/ShareHarness-<time>.xcresult`). |

The tests read them as `TEST_RUNNER_<name>`.

After a device run, the App Group's `Shares-v2/` should be empty, with no legacy `Shares/`. Check with `xcrun devicectl device info files --domain-type appGroupDataContainer`.
