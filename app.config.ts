import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { ConfigContext, ExpoConfig } from "expo/config";

export type AppVariant = "development" | "preview" | "production";

interface VariantConfig {
  readonly name: string;
  readonly scheme: string;
  readonly applicationId: string;
}

// Changing an identifier later orphans installed identities: the phone must be
// reinstalled and re-paired.
export const VARIANTS: Readonly<Record<AppVariant, VariantConfig>> = {
  development: { name: "Noli Dev", scheme: "noli-dev", applicationId: "codes.noli.mobile.dev" },
  preview: {
    name: "Noli Preview",
    scheme: "noli-preview",
    applicationId: "codes.noli.mobile.preview",
  },
  production: { name: "Noli", scheme: "noli", applicationId: "codes.noli.mobile" },
};

/**
 * The app's version (CFBundleShortVersionString, Android versionName).
 * release.yml checks a `v*` tag against it and package.json.
 */
export const APP_VERSION = "0.1.1";

/**
 * The store build number for a version: major * 10000 + minor * 100 + patch,
 * so 0.1.0 is 100 and 0.1.1 is 101. Android's versionCode and iOS's
 * CFBundleVersion both use it. Each store refuses a number it has already
 * seen and Play refuses a lower one, so it must grow with every release;
 * minor and patch are therefore capped at 99 and pre-release versions
 * (0.2.0-rc.1, which App Store Connect refuses as a version anyway) have no
 * number. Every variant shares APP_VERSION, so a version no store could take
 * fails every build, in pull-request CI rather than first at a release tag.
 */
export function storeBuildNumber(version: string): number {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/.exec(version);
  if (!match) {
    throw new Error(
      `The app version must be major.minor.patch with minor and patch at most 99 for a store build number; got ${JSON.stringify(version)}.`,
    );
  }
  const [major, minor, patch] = match.slice(1).map(Number) as [number, number, number];
  const number = major * 10000 + minor * 100 + patch;
  // Google Play's largest versionCode.
  if (number > 2_100_000_000) {
    throw new Error(`${version} gives build number ${number}, above Google Play's 2100000000.`);
  }
  return number;
}

// Floors qualified with Mesh Core's mobile artifacts: its release builds the
// XCFramework for iOS 17.0 and the AAR for API 26, so the
// app declares the same. Both are above the SDK floors (Expo SDK 58 modules
// declare iOS 16.4, React Native 0.88 minSdk 24).
export const IOS_DEPLOYMENT_TARGET = "17.0";
export const ANDROID_MIN_SDK = 26;

export const JETBRAINS_MONO = {
  file: "./assets/fonts/JetBrainsMonoNLNerdFontMono-Regular.ttf",
  // The font's PostScript name. iOS resolves embedded fonts by it, and the
  // Android alias below uses the same string so one family name works on both.
  family: "JetBrainsMonoNLNFM-Regular",
} as const;

export const NATIVE_FINGERPRINT_FILE = "noli-native-fingerprint.json";
/** Written by plugins/withNativeVariant.cjs. */
export const NATIVE_VARIANT_FILE = "noli-native-variant.json";

/**
 * Brand images, generated from the presentation package's logo geometry by
 * scripts/brand-assets.ts. Development and preview icons
 * carry a corner ribbon so the three variants are told apart on a device.
 */
export const BRAND_ASSETS = "./assets/brand";
/** Evergruv dark and light --bg: the icon tile and the two splash backgrounds. */
export const BRAND_TILE = "#1D2021";
export const BRAND_SPLASH_LIGHT = "#F5F5F2";
/** Splash mark width in points. */
export const SPLASH_IMAGE_WIDTH = 160;

/**
 * Voice input's purpose strings: iOS shows them in the
 * system prompts the first time the composer's microphone is used.
 */
export const VOICE_PURPOSE = {
  microphone: "Noli listens through the microphone only while you dictate a message.",
  speech:
    "Noli turns your dictation into text with Apple's speech recognition, on this device whenever the language allows.",
} as const;

const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;
const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;

export function resolveAppVariant(value: string | undefined): AppVariant {
  if (value === undefined || value === "") return "development";
  if (value === "development" || value === "preview" || value === "production") return value;
  throw new Error(
    `APP_VARIANT must be development, preview or production; got ${JSON.stringify(value)}.`,
  );
}

/**
 * The Apple team kind decides which entitlements can be signed. A paid
 * Apple Developer Program team provisions push, associated domains, Sign in
 * with Apple and App Groups; an Xcode Personal Team (free Apple ID) cannot,
 * so `personal` strips them (plugins/withoutIosPersonalTeamCapabilities.cjs).
 */
export type IosTeamKind = "paid" | "personal";

export interface IosSigningTeam {
  readonly teamId: string;
  readonly kind: IosTeamKind;
  /** Personal Team only: the real bundle ids belong to the paid team. */
  readonly bundleIdentifier: string | undefined;
}

/**
 * Reads the iOS signing inputs: NOLI_IOS_TEAM_ID, NOLI_IOS_TEAM_KIND
 * (`paid`, the default, or `personal`) and, for a Personal Team only,
 * NOLI_IOS_BUNDLE_ID. Returns null for unsigned builds. Anything ambiguous
 * throws rather than guessing which entitlements the team can sign.
 */
export function resolveIosTeam(
  env: Readonly<Record<string, string | undefined>>,
): IosSigningTeam | null {
  const teamId = env.NOLI_IOS_TEAM_ID?.trim();
  const kindValue = env.NOLI_IOS_TEAM_KIND?.trim();
  const bundleIdentifier = env.NOLI_IOS_BUNDLE_ID?.trim() || undefined;
  if (!teamId) {
    if (kindValue || bundleIdentifier) {
      throw new Error(
        "NOLI_IOS_TEAM_KIND and NOLI_IOS_BUNDLE_ID only apply to signed builds; set NOLI_IOS_TEAM_ID too.",
      );
    }
    return null;
  }
  if (!TEAM_ID_PATTERN.test(teamId)) {
    throw new Error(
      "NOLI_IOS_TEAM_ID must be the 10-character Apple team identifier shown in Xcode.",
    );
  }
  if (
    kindValue !== undefined &&
    kindValue !== "" &&
    kindValue !== "paid" &&
    kindValue !== "personal"
  ) {
    throw new Error(
      `NOLI_IOS_TEAM_KIND must be paid or personal; got ${JSON.stringify(kindValue)}.`,
    );
  }
  const kind: IosTeamKind = kindValue === "personal" ? "personal" : "paid";
  if (bundleIdentifier && kind !== "personal") {
    throw new Error(
      "NOLI_IOS_BUNDLE_ID only applies to NOLI_IOS_TEAM_KIND=personal; the paid team signs the real bundle ids.",
    );
  }
  if (bundleIdentifier && !IDENTIFIER_PATTERN.test(bundleIdentifier)) {
    throw new Error(
      "NOLI_IOS_BUNDLE_ID must be a reverse-DNS identifier such as me.example.noli.dev.",
    );
  }
  return { teamId, kind, bundleIdentifier };
}

/**
 * The fingerprint plugin writes one file per generated native project. The
 * embedded public config is produced during the native build from this file,
 * which is how Settings -> About shows the fingerprint of the installed binary.
 * `extra` is excluded from the fingerprint (fingerprint.config.js), so reading
 * it here cannot feed back into the hash.
 */
function readNativeFingerprint(projectRoot: string, platform: "ios" | "android"): string | null {
  const file = path.join(projectRoot, platform, NATIVE_FINGERPRINT_FILE);
  if (!existsSync(file)) return null;
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "hash" in parsed &&
    typeof parsed.hash === "string"
  ) {
    return parsed.hash;
  }
  throw new Error(`${file} is malformed; run expo prebuild --clean again.`);
}

/**
 * The variant the generated native project was prebuilt as
 * (plugins/withNativeVariant.cjs), or null before a prebuild. The native
 * build evaluates this config again to embed it, possibly without
 * APP_VARIANT, so About reads this rather than `appVariant`.
 */
function readNativeVariant(projectRoot: string, platform: "ios" | "android"): AppVariant | null {
  const file = path.join(projectRoot, platform, NATIVE_VARIANT_FILE);
  if (!existsSync(file)) return null;
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed === "object" && parsed !== null && "variant" in parsed) {
    const variant = parsed.variant;
    if (variant === "development" || variant === "preview" || variant === "production") {
      return variant;
    }
  }
  throw new Error(`${file} is malformed; run expo prebuild --clean again.`);
}

/** Items one share may carry: T3's eight. */
export const SHARE_MAX_ITEMS = 8;

/**
 * The App Group the share extension and the app share; the app reads
 * `Shares/` in its container (src/features/sharing). Its own App Group per
 * variant, so variants installed side by side never see each other's shares.
 */
export function shareAppGroup(bundleIdentifier: string): string {
  return `group.${bundleIdentifier}`;
}

export function createAppConfig(
  env: Readonly<Record<string, string | undefined>>,
  projectRoot: string,
): ExpoConfig {
  const variant = resolveAppVariant(env.APP_VARIANT);
  const ids = VARIANTS[variant];
  const iosTeam = resolveIosTeam(env);
  const iosBundleIdentifier = iosTeam?.bundleIdentifier ?? ids.applicationId;
  // Unsigned (simulator, CI) and paid-team builds; a Personal Team can't sign App Groups.
  const shareExtension = iosTeam?.kind !== "personal";

  return {
    name: ids.name,
    slug: "noli-mobile",
    version: APP_VERSION,
    platforms: ["ios", "android"],
    scheme: ids.scheme,
    orientation: "portrait",
    userInterfaceStyle: "automatic",
    // Also the legacy (pre-adaptive) Android launcher icon.
    icon: `${BRAND_ASSETS}/icon-${variant}.png`,
    ios: {
      bundleIdentifier: iosBundleIdentifier,
      buildNumber: String(storeBuildNumber(APP_VERSION)),
      supportsTablet: false,
      deploymentTarget: IOS_DEPLOYMENT_TARGET,
      ...(iosTeam ? { appleTeamId: iosTeam.teamId } : {}),
      infoPlist: {
        // Mesh Core's embedded Tailscale node takes direct LAN paths when it
        // may; iOS asks for Local Network access the first time it tries
        // (discovery or a connection), never at launch. Denied, traffic uses
        // Tailscale's relays.
        NSLocalNetworkUsageDescription:
          "Noli connects directly to your machines on this network when possible. Otherwise it uses Tailscale relays.",
        // Export compliance: the app's own encryption (WireGuard in the
        // embedded Tailscale node, TLS, SQLCipher for the cache) uses only
        // standard algorithms, and the App Store release excludes France.
        // For those answers App Store Connect's encryption documentation step
        // requires no documents and says to declare the key false. `true`
        // without an ITSEncryptionExportComplianceCode is refused at upload
        // (ITMS-90592).
        ITSAppUsesNonExemptEncryption: false,
      },
      icon: {
        light: `${BRAND_ASSETS}/icon-${variant}.png`,
        dark: `${BRAND_ASSETS}/icon-${variant}-dark.png`,
        tinted: `${BRAND_ASSETS}/icon-${variant}-tinted.png`,
      },
    },
    android: {
      package: ids.applicationId,
      versionCode: storeBuildNumber(APP_VERSION),
      // Android 13+ OnBackInvokedCallback dispatch, which gives the stack the
      // predictive-back animation on Android 14+. withAndroidPredictiveBackCompat
      // keeps JS back handling alive on Android 13-15.
      predictiveBackGestureEnabled: true,
      // No Auto Backup or adb backup: the mesh identity, cache
      // keys, database and attachments never leave the device. Device-to-device
      // transfer on Android 12+ ignores this flag; withNoBackupStorage's
      // dataExtractionRules exclude everything from it.
      allowBackup: false,
      adaptiveIcon: {
        foregroundImage: `${BRAND_ASSETS}/adaptive-foreground.png`,
        backgroundImage: `${BRAND_ASSETS}/adaptive-background-${variant}.png`,
        backgroundColor: BRAND_TILE,
        monochromeImage: `${BRAND_ASSETS}/adaptive-monochrome-${variant}.png`,
      },
      // No cleartext traffic or extra permissions: the mesh runtime module
      // declares the network permissions it needs in its own manifest.
      blockedPermissions: [
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
      ],
    },
    plugins: [
      // Registered first because Expo runs mods of one kind in reverse
      // registration order: the first-registered entitlements mod runs last,
      // so it sees what every other plugin added. Personal Teams only.
      ...(iosTeam?.kind === "personal" ? ["./plugins/withoutIosPersonalTeamCapabilities.cjs"] : []),
      [
        "expo-font",
        {
          ios: { fonts: [JETBRAINS_MONO.file] },
          android: {
            fonts: [
              {
                fontFamily: JETBRAINS_MONO.family,
                fontDefinitions: [{ path: JETBRAINS_MONO.file, weight: 400 }],
              },
            ],
          },
        },
      ],
      [
        "expo-splash-screen",
        {
          image: `${BRAND_ASSETS}/splash-light.png`,
          backgroundColor: BRAND_SPLASH_LIGHT,
          imageWidth: SPLASH_IMAGE_WIDTH,
          dark: { image: `${BRAND_ASSETS}/splash-dark.png`, backgroundColor: BRAND_TILE },
        },
      ],
      [
        "expo-build-properties",
        {
          android: {
            minSdkVersion: ANDROID_MIN_SDK,
            // 64-bit only: these are the ABIs Mesh Core ships
            // and the ones with 16 KiB page-aligned native libraries; 32-bit
            // React Native libraries are 4 KiB aligned and fail check-16k.
            buildArchs: ["arm64-v8a", "x86_64"],
          },
        },
      ],
      // The cache database is SQLCipher, keyed natively by noli-vault;
      // without it the iOS app fails to link and Android's
      // vault reports the cache unavailable instead of opening it unencrypted.
      [
        "expo-sqlite",
        {
          useSQLCipher: true,
          android: {
            // expo-sqlite hides native symbols by default; noli-vault binds its C API.
            customBuildFlags: '-DSQLITE_API=__attribute__((visibility("default")))',
          },
        },
      ],
      // Composer photos: PHPicker/Android photo picker need no library access,
      // so iOS never asks for it. The purpose string is still required:
      // expo-image-picker's binary references the photo library API, and App
      // Store processing refuses a build without NSPhotoLibraryUsageDescription
      // (ITMS-90683, build 0.1.1 (101)).
      // The one camera purpose string also covers scanning a pairing code (modules/noli-qr-scanner).
      // Images only; its microphone setting is dictation's: `false` here would
      // drop NSMicrophoneUsageDescription and block RECORD_AUDIO for the whole app.
      [
        "expo-image-picker",
        {
          cameraPermission:
            "Noli uses the camera to attach a photo to a message or to scan a machine's pairing code.",
          photosPermission: "Noli attaches the photos you pick to a message.",
          microphonePermission: VOICE_PURPOSE.microphone,
        },
      ],
      // Share to draft. iOS: a share extension that copies
      // into the App Group container (no networking); its controller is
      // Noli's (plugins/withNoliShareExtension.cjs, registered before
      // expo-sharing so it replaces the template). A Personal Team can't sign
      // App Groups, so those builds have no extension. Android: ACTION_SEND
      // and ACTION_SEND_MULTIPLE on the main activity.
      ...(shareExtension ? ["./plugins/withNoliShareExtension.cjs"] : []),
      [
        "expo-sharing",
        {
          ios: {
            enabled: shareExtension,
            appGroupId: shareAppGroup(iosBundleIdentifier),
            activationRule: {
              supportsText: true,
              supportsWebUrlWithMaxCount: SHARE_MAX_ITEMS,
              supportsImageWithMaxCount: SHARE_MAX_ITEMS,
              supportsFileWithMaxCount: SHARE_MAX_ITEMS,
            },
          },
          android: {
            enabled: true,
            singleShareMimeTypes: ["text/plain", "image/*", "*/*"],
            multipleShareMimeTypes: ["image/*", "*/*"],
          },
        },
      ],
      "./plugins/withAndroidPredictiveBackCompat.cjs",
      "./plugins/withNativeFingerprint.cjs",
      "./plugins/withNativeVariant.cjs",
      "./plugins/withAndroidReleaseSigning.cjs",
      // Gradle heap and worker count sized for CI's parallel Android builds.
      "./plugins/withGradleMemory.cjs",
      // Cache database, drafts and attachments never leave the device.
      "./plugins/withNoBackupStorage.cjs",
      ["./plugins/withIosUiTests.cjs", { deploymentTarget: IOS_DEPLOYMENT_TARGET }],
      "./plugins/withNoliRuntimeTests.cjs",
      // The forge marks and Tasks glyph native menus show.
      "./plugins/withMenuIcons.cjs",
      // The patched long-press menu's native tests.
      "./plugins/withMenuTests.cjs",
      // The patched react-native-worklets' native tests.
      "./plugins/withWorkletsTests.cjs",
      // The radio's background audio mode and its native tests.
      "./plugins/withRadioAudio.cjs",
      // Voice input's purpose strings and its native tests.
      ["./plugins/withVoiceInput.cjs", VOICE_PURPOSE],
      "./plugins/withNoliVaultTests.cjs",
      "./plugins/withNoliTerminalTests.cjs",
      "./plugins/withNoliQrScannerTests.cjs",
      // The perf frame counter (modules/noli-frame-meter) is never built into production.
      ["./plugins/withFrameMeterGate.cjs", { variant }],
      "./plugins/withDeterministicXcodeUuids.cjs",
    ],
    extra: {
      appVariant: variant,
      // Where the app looks for shares from the extension; null without one.
      shareAppGroup: shareExtension ? shareAppGroup(iosBundleIdentifier) : null,
      nativeVariant: {
        ios: readNativeVariant(projectRoot, "ios"),
        android: readNativeVariant(projectRoot, "android"),
      },
      nativeFingerprint: {
        ios: readNativeFingerprint(projectRoot, "ios"),
        android: readNativeFingerprint(projectRoot, "android"),
      },
    },
  };
}

export default ({ projectRoot }: ConfigContext): ExpoConfig =>
  createAppConfig(process.env, projectRoot ?? __dirname);
