# Noli Mobile

The [Noli](https://github.com/MelonSmasher/noli) app for iPhone and Android: follow and steer the coding agents on your own Noli machines from your phone. The phone only controls your machines; it reaches them over Noli Mesh, a Tailscale node inside the app, with no system VPN.

## Install

Coming to the App Store and Google Play. Until then, build it from source.

## Pair with a machine

1. Run [Noli](https://github.com/MelonSmasher/noli/releases) 0.1.0 or newer (the desktop app or `noli-server`) with Noli Mesh enabled.
2. In the app, join Noli Mesh, pick the machine and compare the emoji on both screens.
3. Approve the phone on the machine: Settings → Mesh in Noli, or `noli-server mesh approve <request id>`.

## Build from source

Needs Bun 1.4.4, Node.js 26 and Python 3.10 or newer, plus Xcode 27 and CocoaPods 1.17 for iOS, or JDK 21 and the Android SDK (platform 37, NDK 27.1) for Android.

```sh
bun install --frozen-lockfile
bun scripts/mesh-core.ts fetch ios android
bun scripts/client-mobile.ts fetch
APP_VARIANT=development bunx expo prebuild --clean
bun run ios    # or: bun run android
```

## License

MIT. See [LICENSE](LICENSE).
