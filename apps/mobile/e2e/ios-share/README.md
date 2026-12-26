# iOS share-sheet harness

UI tests for Noli's iOS share extension (`plugins/share-extension/`), as a user meets it.

- **The host app** (`HostApp/`) opens the system share sheet with one kind of content.
- **The tests** (`UITests/`) pick Noli in the sheet and check what arrives in the app.

It runs unattended on a device or a simulator, so it can be repeated after any change to the share path. Nothing in the app's build refers to this folder, and it never ships.

**Only against a test install.** Run it only against a Noli installation whose data is disposable, such as a preview build paired with a throwaway machine. The scripts refuse to run without `NOLI_SHARE_TEST_INSTALL=1`. The reason is that sharing into Noli does what the app is meant to do: launching Noli imports any pending share, and a share lands in the remembered project's draft. No UI test can keep that away from someone's real drafts.

## What it shares, and what it checks

The host app makes every fixture on the device at run time, so the repository holds no binary files. Every name and text carries the test's tag, `noli-uitest-<run>-<test>`. The host app removes earlier tests' files when it makes new ones.

| Test                  | Shared                                              | Expected in the draft                                         |
| --------------------- | --------------------------------------------------- | ------------------------------------------------------------- |
| `test01Link`          | a web link                                          | exactly the link, as text                                     |
| `test02PlainText`     | plain text                                          | exactly the text                                              |
| `test03RichText`      | RTF plus plain text, as Notes offers a selection    | the plain text, not an .rtf file                              |
| `test04Screenshot`    | a PNG                                               | a `…-screenshot.png` image                                    |
| `test05HeicPhoto`     | a HEIC stored rotated (EXIF orientation 6) with GPS | `…-photo.jpg`: converted to JPEG                              |
| `test06Pdf`           | a PDF                                               | a `…-document.pdf` file chip                                  |
| `test07Folder`        | a folder                                            | no draft; "Could not import shared content" naming the folder |
| `test08TwoImages`     | two PNGs at once                                    | both images                                                   |
| `test09SameLinkTwice` | the same link, shared twice                         | two separate shares, each its own draft                       |

A share opens a new-task draft in Noli's remembered project ("Use last project for new threads", on by default). The tests rely on that:

1. **Check the project.** The draft's project control (`new-task-project`) must name `NOLI_SHARE_PROJECT`.
2. **Check the contents.** The test focuses the composer, so its attachment strip shows. The draft must then hold exactly the share's text and attachments: images in the strip, other files as a chip in the text.
3. **Clear them.** Images go through their "Remove …" buttons. Text and file chips go together, through Select All and delete. Then the test checks the draft is empty and backs out to Home.

Run it on an iPhone (on an iPad's split view, the draft column has no Back button). Turn Home's project filter off: New chat starts in the filtered project, while a share goes to the remembered one.

The tests never pick a project, so the remembered project never changes. Before each share, the test opens New chat from Home, checks that it opens in `NOLI_SHARE_PROJECT`, and backs out. If it doesn't, nothing is shared: open a New task in that project once, by hand.

## On a phone with someone's data

The tests are meant to run on a real phone, and they act only on content they can prove is this run's.

- **Not the store build.** The scripts and the tests refuse `codes.noli.mobile`.
- **Before each share,** Noli is relaunched in English and must hold at Home for a few seconds. New chat's draft must stay empty for two seconds before the test backs out of it. A pending share, a queued one in the App Group, or a parked one that fails again shows on launch. So if a share, a draft or an alert appears, the test fails before sharing anything.
- **Clearing** happens only when the draft is in `NOLI_SHARE_PROJECT` and holds exactly this test's text and attachments. Anything else fails the test and is left untouched. The worst case is the test's own content left in that project's draft, never anything of the user's removed.
- **Alerts** are answered only by their title, this test's tag and the buttons expected. Any other alert fails the test and is left open.
- **Failure messages** give counts and categories only. They never quote a draft's text or names.
- **Teardown** acts only on the test's own share, and fails if it cannot clear it.
- **Uploads.** Attachments in a draft are uploaded to the machine at once, so each run uploads its images and PDF to the machine of `NOLI_SHARE_PROJECT`. They are never sent in a message. The server removes such unsent uploads about a day after upload, in a sweep that runs with later uploads (`sweepStalePendingAttachments`). Use a test machine.
- **Untouched:** no message is sent, and no thread, machine or setting is changed.
- **Screenshots** are off by default, because Noli's screens can show project names. With `NOLI_SHARE_SCREENSHOTS=1`, each step attaches one of Noli. The share sheet, which can show contacts, is never captured. XCTest's automatic screenshots and diagnostics are off, and results go outside the repository (`NOLI_SHARE_OUT`).

To look at the app's sealed files after a test, run that test alone with `NOLI_SHARE_KEEP=1`. Its share stays in the draft; remove it by hand afterwards.

For a check from outside the app, the App Group's queue should be empty before and after a run, with no legacy `Shares/`:

```sh
xcrun devicectl device info files --device <device id> --domain-type appGroupDataContainer \
  --domain-identifier group.codes.noli.mobile.preview --subdirectory Shares-v2
```

**Left outside Noli.** The harness app and its UI-test runner stay installed, and the share sheet learns from picking Noli. To remove the apps:

```sh
xcrun devicectl device uninstall app --device <device id> codes.noli.mobile.share-harness
xcrun devicectl device uninstall app --device <device id> codes.noli.mobile.share-harness.uitests.xctrunner
```

The selectors are English, which is why Noli is relaunched in English. The system share sheet stays in the device's language, so expect "More" to need translating on a device that isn't set to English.

The locked-device launch (§6.1) needs hands on the device, and is not covered here.

## Running it

XcodeGen generates the project from `project.yml`. The scripts do that when `xcodegen` is on the `PATH`.

**On a device** with the Noli build under test installed (the preview variant by default):

```sh
NOLI_SHARE_TEST_INSTALL=1 NOLI_SHARE_PROJECT="<the remembered project on a test machine>" \
  apps/mobile/e2e/ios-share/run-device.sh <device id> <team id>
```

Both targets (`codes.noli.mobile.share-harness` and its UI-test runner) have no entitlements, so automatic signing with the team's wildcard development profile covers them.

**On a simulator** with a Noli build and its extension installed:

```sh
NOLI_SHARE_TEST_INSTALL=1 NOLI_APP_BUNDLE_ID=codes.noli.mobile.dev NOLI_SHARE_TARGET="Noli Dev" \
  NOLI_SHARE_RELAUNCH=0 NOLI_SHARE_ONLY=test01Link \
  apps/mobile/e2e/ios-share/run-simulator.sh <simulator id>
```

A simulator has no paired machine. So without `NOLI_SHARE_PROJECT`, a test checks only that the share opens Noli's project picker, and leaves the share pending. Run one test at a time, and reset Noli's data between runs (#122: Back from that picker cannot leave the blank draft behind it).

A development build shows its launcher when relaunched. Set `NOLI_SHARE_RELAUNCH=0`, and leave Noli at Home first.

Settings for both scripts:

| Setting                     | Meaning                                                                        |
| --------------------------- | ------------------------------------------------------------------------------ |
| `NOLI_SHARE_TEST_INSTALL=1` | Required: the Noli under test is a disposable test install.                    |
| `NOLI_SHARE_PROJECT`        | Noli's remembered project, where shares land (required on a device).           |
| `NOLI_APP_BUNDLE_ID`        | The Noli build under test (default `codes.noli.mobile.preview`).               |
| `NOLI_SHARE_TARGET`         | Its name in the share sheet (default "Noli Preview").                          |
| `NOLI_SHARE_ONLY`           | One test, for example `test05HeicPhoto`.                                       |
| `NOLI_SHARE_KEEP=1`         | Leave the test's import in the composer (with `NOLI_SHARE_ONLY`).              |
| `NOLI_SHARE_SCREENSHOTS=1`  | Attach screenshots of Noli at each step.                                       |
| `NOLI_SHARE_RELAUNCH=0`     | Activate Noli instead of relaunching it (a development build).                 |
| `NOLI_SHARE_OUT`            | Where results and build products go (default `$TMPDIR/noli-share-harness`).    |
| `RESULTS`                   | The `.xcresult` path (default `$NOLI_SHARE_OUT/ShareHarness-<time>.xcresult`). |

The tests read them as `TEST_RUNNER_<name>`.

After a device run, the App Group's `Shares-v2/` should be empty, with no legacy `Shares/`. Check with `xcrun devicectl device info files --domain-type appGroupDataContainer`.
