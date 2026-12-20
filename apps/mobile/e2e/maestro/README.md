# Maestro flows

The app's own flows, run at promotion (PORT-PLAN.md §10.5): deterministic, with no server and no machine paired. They check structure and text through the accessibility tree (labels, text, selection and enabled state), never pixels.

## The flows

| Flow                             | What it checks                                                                                                                                                                          | Tags                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `flows/first-run.yaml`           | Welcome; Get started up to the Tailscale step (step 2 of 6, no sign-in); back; Not now to Home and its navigation.                                                                      | `first-run`, `i18n`, `large-text`   |
| `flows/settings-appearance.yaml` | The color scheme and theme pickers select what is tapped; Open VSX's search is there (nothing is searched).                                                                             | `settings`, `i18n`, `large-text`    |
| `flows/settings-radio.yaml`      | Labs: Radio is off on a fresh install, so its player and volume rows aren't shown; its hosts are listed.                                                                                | `settings`, `i18n`                  |
| `flows/settings-mesh.yaml`       | Noli Mesh with no machines paired.                                                                                                                                                      | `settings`, `i18n`                  |
| `flows/settings-providers.yaml`  | Providers needs a machine: its row shows, can't be opened.                                                                                                                              | `settings`, `i18n`                  |
| `flows/catalog.yaml`             | The component catalog (Settings › UI components): every page draws; sub-agent notices take web's symbols; an approval answers and a stale one can't; long segment labels stay readable. | `development`, `i18n`, `large-text` |
| `share/share-draft.yaml`         | The share draft with no machine. The runner shares text in first (Android).                                                                                                             | `share`, `i18n`                     |

The component catalog is in development builds only (`src/lib/developmentBuild.ts`: a debug build, or the `development` variant's release build). Its Agents page shows the ghost, notices, approval cards and long segments with made-up data. Pass `--production` to a runner to skip the `development` flows on a store variant.

## The passes

`passes.mts` defines them; both runners use it.

- **English:** every flow, then the share draft.
- **German:** the flows tagged `i18n`, then the share draft. The app starts in English until a language is chosen, so `subflows/welcome.yaml` chooses it in Settings › General and relaunches: the first run shows again on each launch until a machine is paired, now in German.
- **Large text** (Android): the flows tagged `large-text`, at Android's largest text size (`font_scale` 2.0), which the runner restores after.

The text the flows look for comes from the app's catalogs: `strings.mts` writes `strings.js`, which each flow loads with `runScript` (NOLI_LANG picks the language). Run it after changing a flow's strings or the catalogs; `strings.test.ts` fails while `strings.js` is out of date, and the generator fails on a string the catalogs don't have or translate two ways.

```sh
node apps/mobile/e2e/maestro/strings.mts
```

## Running them

You need Maestro `MAESTRO_VERSION` (`passes.mts`) and Node, the repository's version. The runners turn off Maestro's usage reports (`MAESTRO_CLI_NO_ANALYTICS`), as CI's job does; set it yourself when you run `maestro` by hand.

### Android

On a running emulator, with the development variant's release APK (`APP_VARIANT=development`, `assembleRelease`; CI's `android-development` artifact). The runner uninstalls the app first and installs it fresh, so any key will do, and the app's data on that device is erased: it refuses a device that isn't an emulator unless given `--allow-device`, for a disposable one. It puts Android's text size back however the run ends.

```sh
node apps/mobile/e2e/maestro/android.mts --apk <noli-development-release.apk> --serial <adb serial> [--maestro <path>] [--out <dir>]
```

CI runs this at promotion (`ci.yml`, `maestro-android`) on an API 36 `google_apis` emulator.

### iOS

With a development build for the simulator: on the Mac, from a prebuild with `APP_VARIANT=development`, build the `Release` configuration for `iphonesimulator` with `ARCHS=arm64` and ad-hoc signing (`CODE_SIGN_IDENTITY=-`), as `ci.yml` builds the production app. Without signing, the app has no keychain and can't open its data.

```sh
node apps/mobile/e2e/maestro/ios.mts --app <Noli Dev.app> [--maestro <path>] [--out <dir>]
```

Each fresh launch clears the simulator's whole keychain (Mesh keeps its key there, and an uninstall leaves it), so the runner makes an iPhone simulator of its own on the newest iOS runtime and deletes it after. To use a booted one instead, pass `--udid <simulator> --erase-keychain`, only for one whose keychain nothing else needs.

It runs the English and German passes. This is a manual promotion gate (`ci.yml`, `manual-gates`), as no Mac runner runs CI's jobs. The share draft and large text aren't automated on iOS: Maestro can't share into the app or set iOS's text size, so the gate checks them by hand.

## Not covered

- **TalkBack and VoiceOver announcements.** Maestro reads the accessibility tree but can't hear what a screen reader says: live regions, `announceForAccessibility`, and focus after a double-tap need a device with the screen reader on.
- **What large text looks like.** The large-text pass checks that every element is still there and reachable at Android's largest size; a label cut short still reads in full to the accessibility tree. Whether text is visibly readable is checked by eye.
- **Colours, icons and motion.** Without pixel baselines (§11 defers them), a flow can't tell a red alert from a grey one, or a bobbing ghost from a still one. The catalog shows them for a person to look at.
- **Anything a machine or the network answers**: pairing, threads, Providers' content, Open VSX search, the radio playing.
