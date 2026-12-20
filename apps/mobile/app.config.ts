import type { ExpoConfig } from "expo/config";

import { BRAND_ASSET_PATHS } from "../../scripts/lib/brand-assets.ts";
import { loadRepoEnv } from "../../scripts/lib/public-config.ts";
import { CHROME_FONT_FAMILIES, INTER_FONT_FAMILIES } from "./src/lib/fontNames.ts";

type AppVariant = "development" | "preview" | "production";

const repoEnv = loadRepoEnv();
Object.assign(process.env, repoEnv);
// Expo's TypeScript setup otherwise installs `typescript` on every start; we typecheck with tsrs.
process.env.EXPO_NO_TYPESCRIPT_SETUP = "1";

const APP_VARIANT = resolveAppVariant(repoEnv.APP_VARIANT);
const isIosPersonalTeamBuild = repoEnv.NOLI_IOS_PERSONAL_TEAM === "1";

/** The app's version (CFBundleShortVersionString, Android versionName), matching the desktop's. */
export const APP_VERSION = "0.2.0";

/**
 * The store build number for a version: major * 10000 + minor * 100 + patch, so 0.2.0 is 200.
 * Android's versionCode and iOS's CFBundleVersion both use it. Each store refuses a number it has
 * already seen and Play refuses a lower one, so minor and patch stay below 100 and pre-release
 * versions have no number. (Old Noli Mobile's formula, kept for the existing store listings.)
 */
export function storeBuildNumber(version: string): number {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/.exec(version);
  if (!match) {
    throw new Error(
      `The app version must be major.minor.patch with minor and patch at most 99; got ${JSON.stringify(version)}.`,
    );
  }
  const [major, minor, patch] = match.slice(1).map(Number) as [number, number, number];
  const number = major * 10000 + minor * 100 + patch;
  // Both stores need at least 1, and Google Play's largest versionCode is 2100000000.
  if (number < 1 || number > 2_100_000_000) {
    throw new Error(
      `${version} gives build number ${number}, outside the stores' 1 to 2100000000.`,
    );
  }
  return number;
}

const personalTeamBundleIdentifier = repoEnv.NOLI_IOS_PERSONAL_TEAM_BUNDLE_ID?.trim();
const IOS_BUNDLE_IDENTIFIER_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

const fromRepoRoot = (relativePath: string) => `../../${relativePath}`;
// Noli's mark (scripts/generate-android-icons.mts) on its icon's field colour, in every variant.
const androidAdaptiveForeground = "./assets/android-icon-foreground.png";
const NOLI_MARK_FIELD = "#1D2021";

if (
  isIosPersonalTeamBuild &&
  (!personalTeamBundleIdentifier ||
    !IOS_BUNDLE_IDENTIFIER_PATTERN.test(personalTeamBundleIdentifier))
) {
  throw new Error(
    "NOLI_IOS_PERSONAL_TEAM_BUNDLE_ID must be a reverse-DNS identifier such as com.example.noli when NOLI_IOS_PERSONAL_TEAM=1.",
  );
}

const DEVELOPMENT_ASSETS = {
  appIcon: fromRepoRoot(BRAND_ASSET_PATHS.developmentIosIconPng),
  iosIcon: fromRepoRoot(BRAND_ASSET_PATHS.developmentIconComposerProject),
  androidAdaptiveForeground,
  androidAdaptiveBackgroundColor: NOLI_MARK_FIELD,
  androidMonochromeIcon: "./assets/android-icon-mark.png",
} as const;

const PREVIEW_ASSETS = {
  appIcon: fromRepoRoot(BRAND_ASSET_PATHS.nightlyIosIconPng),
  iosIcon: fromRepoRoot(BRAND_ASSET_PATHS.nightlyIconComposerProject),
  androidAdaptiveForeground,
  androidAdaptiveBackgroundColor: NOLI_MARK_FIELD,
  androidMonochromeIcon: "./assets/android-icon-mark.png",
} as const;

const RELEASE_ASSETS = {
  appIcon: fromRepoRoot(BRAND_ASSET_PATHS.productionIosIconPng),
  iosIcon: fromRepoRoot(BRAND_ASSET_PATHS.productionIconComposerProject),
  androidAdaptiveForeground,
  androidAdaptiveBackgroundColor: NOLI_MARK_FIELD,
  androidMonochromeIcon: "./assets/android-icon-mark.png",
} as const;

export const VARIANT_CONFIG = {
  development: {
    appName: "Noli Dev",
    scheme: "noli-dev",
    iosBundleIdentifier: "codes.noli.mobile.dev",
    androidPackage: "codes.noli.mobile.dev",
    assets: DEVELOPMENT_ASSETS,
  },
  preview: {
    appName: "Noli Preview",
    scheme: "noli-preview",
    iosBundleIdentifier: "codes.noli.mobile.preview",
    androidPackage: "codes.noli.mobile.preview",
    assets: PREVIEW_ASSETS,
  },
  production: {
    appName: "Noli",
    scheme: "noli",
    iosBundleIdentifier: "codes.noli.mobile",
    androidPackage: "codes.noli.mobile",
    assets: RELEASE_ASSETS,
  },
} as const;

function resolveAppVariant(value: string | undefined): AppVariant {
  switch (value) {
    case "development":
    case "preview":
    case "production":
      return value;
    case undefined:
      return "production";
    default:
      throw new Error("APP_VARIANT must be development, preview, or production.");
  }
}

const variant = VARIANT_CONFIG[APP_VARIANT];
const iosBundleIdentifier = isIosPersonalTeamBuild
  ? personalTeamBundleIdentifier!
  : variant.iosBundleIdentifier;

// Noli's type (noli/docs/internals/11_design-language.md, principle 2): Inter, the desktop's
// sans, for prose, and JetBrains Mono for chrome. Code keeps its own monospace choice.
const interFonts = {
  regular: "@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf",
  medium: "@expo-google-fonts/inter/500Medium/Inter_500Medium.ttf",
  semibold: "@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf",
  bold: "@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf",
} as const;

const chromeFonts = {
  regular: "@expo-google-fonts/jetbrains-mono/400Regular/JetBrainsMono_400Regular.ttf",
  medium: "@expo-google-fonts/jetbrains-mono/500Medium/JetBrainsMono_500Medium.ttf",
  bold: "@expo-google-fonts/jetbrains-mono/700Bold/JetBrainsMono_700Bold.ttf",
} as const;

const mesloFonts = {
  regular: "./assets/fonts/MesloLGS-NF-Regular.ttf",
  bold: "./assets/fonts/MesloLGS-NF-Bold.ttf",
} as const;

const sharingPlugin: NonNullable<ExpoConfig["plugins"]>[number] = [
  "expo-sharing",
  {
    ios: {
      // Personal Teams cannot sign App Groups or extension targets; keep local builds usable.
      enabled: !isIosPersonalTeamBuild,
      extensionBundleIdentifier: `${iosBundleIdentifier}.expo-sharing-extension`,
      appGroupId: `group.${iosBundleIdentifier}`,
      activationRule: {
        supportsText: true,
        supportsWebUrlWithMaxCount: 1,
        supportsImageWithMaxCount: 8,
        supportsMovieWithMaxCount: 8,
        supportsFileWithMaxCount: 8,
      },
    },
    android: {
      enabled: true,
      singleShareMimeTypes: ["*/*"],
      multipleShareMimeTypes: ["*/*"],
    },
  },
];

// Match iOS PostScript names on Android so RN and the native composer share fonts before runtime loading.

const config: ExpoConfig = {
  name: variant.appName,
  slug: "noli-mobile",
  platforms: ["ios", "android"],
  scheme: variant.scheme,
  version: APP_VERSION,
  orientation: "portrait",
  icon: variant.assets.appIcon,
  userInterfaceStyle: "automatic",
  ios: {
    icon: variant.assets.iosIcon,
    supportsTablet: true,
    requireFullScreen: process.env.NOLI_SHOWCASE_CAPTURE_BUILD === "1",
    bundleIdentifier: iosBundleIdentifier,
    buildNumber: String(storeBuildNumber(APP_VERSION)),
    // Avoid Personal Team fallback: it cannot sign App Groups, Apple sign-in or push entitlements.
    ...(repoEnv.NOLI_IOS_TEAM_ID ? { appleTeamId: repoEnv.NOLI_IOS_TEAM_ID } : {}),
    entitlements: {
      "keychain-access-groups": [`$(AppIdentifierPrefix)${variant.iosBundleIdentifier}`],
    },
    infoPlist: {
      UISupportedInterfaceOrientations: [
        "UIInterfaceOrientationPortrait",
        "UIInterfaceOrientationLandscapeLeft",
        "UIInterfaceOrientationLandscapeRight",
      ],
      NSLocalNetworkUsageDescription:
        "Noli connects directly to your machines on this network when possible. Otherwise it uses Tailscale relays.",
      // Built with the iOS 27 SDK, only view controllers can hide or style the status bar.
      UIViewControllerBasedStatusBarAppearance: true,
      NSPhotoLibraryAddUsageDescription:
        "Allow Noli to save images and videos to your photo library.",
      // For read aloud and Radio, which play in the background (section 3.3 of PORT-PLAN.md).
      UIBackgroundModes: ["audio"],
      ITSAppUsesNonExemptEncryption: false,
      // Capture builds disable multitasking because iPadOS otherwise ignores orientation requests.
      ...(process.env.NOLI_SHOWCASE_CAPTURE_BUILD === "1"
        ? {
            "UISupportedInterfaceOrientations~ipad": [
              "UIInterfaceOrientationPortrait",
              "UIInterfaceOrientationPortraitUpsideDown",
              "UIInterfaceOrientationLandscapeLeft",
              "UIInterfaceOrientationLandscapeRight",
            ],
          }
        : {}),
    },
  },
  android: {
    icon: variant.assets.appIcon,
    package: variant.androidPackage,
    versionCode: storeBuildNumber(APP_VERSION),
    // Cloud and adb backup; device-to-device transfer is excluded by withNoBackupStorage's rules.
    allowBackup: false,
    adaptiveIcon: {
      backgroundColor: variant.assets.androidAdaptiveBackgroundColor,
      foregroundImage: variant.assets.androidAdaptiveForeground,
      monochromeImage: variant.assets.androidMonochromeIcon,
    },
    // JS back dispatch needs RN's Android 16 shim and withAndroidPredictiveBackCompat on Android 13-15.
    predictiveBackGestureEnabled: true,
    // Declared by libraries for features the app doesn't use: expo-sensors' pedometer, Expo's
    // template overlay for the dev menu, legacy storage (media is saved through MediaStore, or
    // shared on Android 9 and older; WebView downloads and image-picker's camera, which would need
    // it there, are unused), and expo-application's Play install referrer.
    blockedPermissions: [
      "android.permission.ACTIVITY_RECOGNITION",
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
    ],
  },
  web: {
    favicon: variant.assets.appIcon,
  },
  plugins: [
    // Store variants declare no Bonjour service; before expo-dev-client, so it runs after.
    ...(APP_VARIANT === "development" ? [] : ["./plugins/withoutDevLauncherBonjour.cjs"]),
    "expo-asset",
    [
      "expo-font",
      {
        ios: {
          fonts: [
            interFonts.regular,
            interFonts.medium,
            interFonts.semibold,
            interFonts.bold,
            chromeFonts.regular,
            chromeFonts.medium,
            chromeFonts.bold,
            mesloFonts.regular,
            mesloFonts.bold,
          ],
        },
        android: {
          fonts: [
            {
              fontFamily: INTER_FONT_FAMILIES.regular,
              fontDefinitions: [{ path: interFonts.regular, weight: 400 }],
            },
            {
              fontFamily: INTER_FONT_FAMILIES.medium,
              fontDefinitions: [{ path: interFonts.medium, weight: 500 }],
            },
            {
              fontFamily: INTER_FONT_FAMILIES.semibold,
              fontDefinitions: [{ path: interFonts.semibold, weight: 600 }],
            },
            {
              fontFamily: INTER_FONT_FAMILIES.bold,
              // Android picks fallback glyphs (such as Vietnamese) at the requested weight, so bold text
              // asks for 700; the 400 entry lets a relative bold step (Typeface.BOLD) land on 700 too.
              fontDefinitions: [
                { path: interFonts.bold, weight: 400 },
                { path: interFonts.bold, weight: 700 },
              ],
            },
            {
              // Chrome takes one family name per weight, as on iOS, where each face is its own name.
              fontFamily: CHROME_FONT_FAMILIES.regular,
              fontDefinitions: [
                { path: chromeFonts.regular, weight: 400 },
                { path: chromeFonts.bold, weight: 700 },
              ],
            },
            {
              fontFamily: CHROME_FONT_FAMILIES.medium,
              fontDefinitions: [{ path: chromeFonts.medium, weight: 500 }],
            },
            {
              fontFamily: CHROME_FONT_FAMILIES.bold,
              fontDefinitions: [
                { path: chromeFonts.bold, weight: 400 },
                { path: chromeFonts.bold, weight: 700 },
              ],
            },
            {
              // One family for both weights, as on iOS, so fontWeight picks the bold file.
              fontFamily: "MesloLGS-NF-Regular",
              fontDefinitions: [
                { path: mesloFonts.regular, weight: 400 },
                { path: mesloFonts.bold, weight: 700 },
              ],
            },
          ],
        },
      },
    ],
    // Excludes every Android backup domain. expo-secure-store's own plugin would set the same
    // manifest attributes, so it is not listed (section 4.1 of .noli-port/PORT-PLAN.md).
    "./plugins/withNoBackupStorage.cjs",
    // The client database is SQLCipher, keyed natively by noli-vault (section 9.3 of
    // .noli-port/PORT-PLAN.md). Without it the iOS app fails to link, and Android's vault reports
    // the cache unavailable instead of opening it unencrypted.
    [
      "expo-sqlite",
      {
        useSQLCipher: true,
        android: {
          // expo-sqlite hides its native symbols by default; noli-vault binds its C API.
          customBuildFlags: '-DSQLITE_API=__attribute__((visibility("default")))',
        },
      },
    ],
    // noli-vault's hosted unit tests (`NoliVault-Unit-Tests`); the app target is unchanged.
    "./plugins/withNoliVaultTests.cjs",
    // noli-radio's hosted unit tests (`NoliRadio-Unit-Tests`); the app target is unchanged.
    "./plugins/withNoliRadioTests.cjs",
    // Noli's share extension controller replaces expo-sharing's template (it queues each share in
    // Shares-v2/ instead of keeping one under a single key); registered before expo-sharing, since
    // dangerous mods run in reverse order. A Personal Team build has no extension.
    ...(isIosPersonalTeamBuild
      ? [sharingPlugin]
      : [
          "./plugins/withShareExtensionDisplayName.cjs",
          "./plugins/withNoliShareExtension.cjs",
          sharingPlugin,
        ]),
    "expo-web-browser",
    [
      "expo-quick-actions",
      {
        androidIcons: {
          shortcut_icon: {
            foregroundImage: variant.assets.androidAdaptiveForeground,
            backgroundColor: variant.assets.androidAdaptiveBackgroundColor,
          },
        },
      },
    ],
    [
      "expo-audio",
      {
        microphonePermission: "Allow Noli to use your microphone for voice input.",
        recordAudioAndroid: true,
        // Read aloud and Radio keep playing in the background; picture in picture stays cut.
        enableBackgroundPlayback: true,
        enableBackgroundRecording: false,
      },
    ],
    [
      "expo-camera",
      {
        cameraPermission:
          "Allow Noli to use your camera to scan pairing QR codes and take photos to attach.",
        microphonePermission: false,
        // Its Android scanner is Google's ML Kit; pairing codes are scanned without it.
        barcodeScannerEnabled: false,
        recordAudioAndroid: false,
      },
    ],
    [
      "expo-image-picker",
      {
        photosPermission: false,
        // `false` makes this plugin add RECORD_AUDIO to blockedPermissions, breaking Android dictation.
        microphonePermission: "Allow Noli to use your microphone for voice input.",
      },
    ],
    [
      "expo-splash-screen",
      {
        // Evergruv's canvas, so the splash hands over to the first screen without a flash.
        backgroundColor: "#f5f5f2",
        dark: {
          backgroundColor: "#1d2021",
        },
      },
    ],
    [
      "expo-build-properties",
      {
        android: {
          // Mesh Core's floor (decision 8 of .noli-port/PORT-PLAN.md).
          minSdkVersion: 26,
          // 64-bit only: the ABIs Mesh Core ships. A 32-bit build would install where its
          // libnolimesh.so is missing (the one-Go-runtime check fails such an APK).
          buildArchs: ["arm64-v8a", "x86_64"],
          // SDK 58 lacks Kotlin 2.3's runtime-inert annotation.
          extraProguardRules: "-dontwarn kotlin.MustUseReturnValues",
        },
        ios: {
          deploymentTarget: "18.0",
        },
      },
    ],
    "./plugins/withIosCocoaPodsUuidCache.cjs",
    // Same inputs, same project.pbxproj: the promotion's reproducible-prebuild check.
    "./plugins/withDeterministicXcodeUuids.cjs",
    // Compile out the unused pedometer to avoid an iOS motion purpose string.
    ["expo-sensors", { motionPermission: false }],
    "./plugins/withAndroidNetworkSecurityConfig.cjs",
    "./plugins/withoutCameraDocumentScanner.cjs",
    "./plugins/withAndroidGradleHeap.cjs",
    // Gradle resolves the settings plugins from Google and Maven Central, never the plugin portal.
    "./plugins/withGradlePluginRepositories.cjs",
    // Release builds sign with NOLI_ANDROID_KEYSTORE*, never the debug key (section 10.3 of the plan).
    "./plugins/withAndroidReleaseSigning.cjs",
    "./plugins/withAndroidInputBackground.cjs",
    "./plugins/withAndroidModernPopupMenu.cjs",
    "./plugins/withAndroidModernAlertDialog.cjs",
    "./plugins/withAndroidPredictiveBackCompat.cjs",
    // MainActivity mods run in reverse order; extend the tablet-orientation override.
    "./plugins/withAndroidWindowDisplayMetrics.cjs",
    "./plugins/withAndroidTabletOrientation.cjs",
    "./plugins/withAndroidFreshLaunchIntent.cjs",
    ...(isIosPersonalTeamBuild ? ["./plugins/withoutIosPersonalTeamCapabilities.cjs"] : []),
  ],
  extra: {
    appVariant: APP_VARIANT,
    iosPersonalTeamBuild: isIosPersonalTeamBuild,
  },
  experiments: {
    // Metro only runs babel-plugin-react-compiler when this is set; see src/reactCompilerCoverage.test.ts.
    reactCompiler: true,
  },
};

export default config;
