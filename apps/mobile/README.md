# Noli Mobile

The app itself. The repository's [README](../../README.md) explains the layout and where this
folder comes from; it is built against Noli's packages in the `noli/` submodule.

It uses native modules, so Expo Go cannot run it; build a development client instead. Nothing is
built in Expo's cloud and nothing updates over the air: releases are built by this repository's
GitHub Actions with `xcodebuild` and Gradle.

## Building a development client

From the repository root:

```bash
pnpm install
pnpm native:prepare          # fetches Mesh Core once the noli-mesh module is in the tree
cd apps/mobile
npx expo prebuild --platform android   # or ios
npx expo run:android                   # or run:ios
```

`pnpm native:prepare` must run before `expo prebuild` and `pod install`: the Mesh module is
autolinked, and CocoaPods and Gradle fail without its artifacts. Android needs the SDK and NDK;
iOS needs Xcode and CocoaPods. A simulator build needs no team, but it must be signed ad hoc
(`CODE_SIGN_IDENTITY=-`, Xcode's "Sign to Run Locally"): a build with `CODE_SIGNING_ALLOWED=NO`
has no keychain entitlement, so the vault refuses to open and Noli stops at "Noli can't open its
data". Device builds read the team from `NOLI_IOS_TEAM_ID`.

With a client installed, start Metro with `npx expo start --dev-client`.

A release build (`./gradlew assembleRelease`) never falls back to the debug key, so it needs a
keystore. For one that is only checked or run on an emulator, make a throwaway key first, from the
repository root: `eval "$(.github/scripts/throwaway-keystore.sh)"`. It can't update an install
signed with the project key.

Only the development variant (`APP_VARIANT=development`, as `pnpm ios:dev` and `pnpm android:dev`
set it) declares the dev launcher's Bonjour service on iOS. A Debug build of the preview or
production variant can't find Metro on the network by itself: enter Metro's URL in its launcher.

## Checks

From the repository root, the per-pull-request checks:

```bash
pnpm fmt:check
pnpm check:workspace   # pnpm-workspace.yaml matches noli/ plus pnpm-workspace.mobile.yaml
pnpm check:identity    # nothing still names upstream outside the credits
pnpm check:outbound    # no telemetry, account or push dependency, and no removed destination
pnpm typecheck
pnpm lint
```

Unit tests run with `npx vp test run` from this folder; the full suites run at each promotion
from `staging`.
