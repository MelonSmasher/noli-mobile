/**
 * The mobile table for Noli's rename (section 4.2 of .noli-port/PORT-PLAN.md): Noli's own text
 * rules, so names match the desktop's, with the phone's own removed and kept paths, catalogs,
 * built artifacts, and extra rules for its store identity and T3's account fields.
 */
import * as Noli from "../../noli/scripts/lib/rebrand-table.ts";

/** A path in upstream's tree, as the table names it. */
const mobile = (path: string) => `apps/mobile/${path}`;

/**
 * What section 3.3 drops from upstream's mobile app, removed on every rename. Features the phone
 * keeps the source of (the preview tunnel) are cut where they are registered instead.
 */
const MOBILE_REMOVED_PATHS: ReadonlyArray<string> = [
  // T3 Connect, Clerk, the relay and its DPoP tokens (O2).
  "src/features/cloud/",
  "src/state/relay.ts",
  "clerk-theme.json",
  "src/features/connection/CloudEnvironmentRows.tsx",
  "src/features/connection/ConnectDeviceApprovalCoordinator.tsx",
  "src/features/connection/connectDeviceApproval.test.ts",
  "src/features/connection/connectDeviceApproval.ts",
  "src/features/settings/SettingsAuthRouteScreen.tsx",
  "modules/t3-native-controls/ios/T3DpopKeys.swift",
  "modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3DpopKeys.kt",
  "modules/t3-native-controls/android/src/test/java/expo/modules/t3nativecontrols/T3DpopKeysTest.kt",
  // Upstream's hosted GitHub app sign-in, which Noli removed.
  "src/features/projects/suggestAppAccess.ts",
  "src/features/pull-requests/SourceControlAppAccessNotice.tsx",
  "src/features/settings/components/SourceControlSignInSection.tsx",
  // Direct host-and-code pairing and the Connect-or-pair welcome; Noli Mesh pairing replaces
  // them (O2, O6).
  "src/connection/onboarding.ts",
  "src/features/connection/WelcomeRouteScreen.tsx",
  "src/features/connection/linkedEnvironmentPrefill.ts",
  // Peer links by pairing code; Noli links paired servers over Mesh, with no code.
  "src/features/connection/LinkSeveralEnvironments.tsx",
  "src/state/peerPairingCode.ts",
  "src/features/connection/ConnectionsNewRouteScreen.test.tsx",
  "src/features/connection/ConnectionsNewRouteScreen.tsx",
  "src/features/connection/devAutoConnect.test.ts",
  "src/features/connection/devAutoConnect.ts",
  "src/features/connection/pairing.test.ts",
  "src/features/connection/pairing.ts",
  // Upstream's import of its own earlier connection list: nothing carries over from 0.1.x (O10).
  "src/connection/migration.test.ts",
  "src/connection/migration.ts",
  // Learned routes, and the split of local from cloud environments: Noli removed direct
  // endpoints and the relay, so nothing is learned and nothing is in the cloud.
  "src/features/settings/EnvironmentRoutesSection.tsx",
  "src/features/connection/environmentSections.test.ts",
  "src/features/connection/environmentSections.ts",
  // Guest share, feedback, server and provider updates: the RPCs are gone from Noli.
  "src/features/settings/OutdatedServerUpdateSection.tsx",
  "src/features/settings/environment-maintenance.test.ts",
  "src/features/settings/environment-maintenance.ts",
  "src/features/settings/environmentUpdateCheck.ts",
  "src/features/threads/FeedbackRequestCard.tsx",
  "src/features/threads/ThreadGuestShareBar.tsx",
  "src/features/threads/ThreadGuestShareSheet.test.tsx",
  "src/features/threads/ThreadGuestShareSheet.tsx",
  "src/features/threads/useCanShareWithGuest.ts",
  "src/features/threads/ComposerFeedback.tsx",
  "src/features/threads/ChatGptSharingStatus.tsx",
  // Google's ML Kit speech engine on Android (section 10.1); recordings still decode for a machine.
  ...[
    "main/java/expo/modules/t3voicetranscription/GoogleVoiceTranscriber.kt",
    "main/java/expo/modules/t3voicetranscription/LivePcmCapture.kt",
    "main/java/expo/modules/t3voicetranscription/LiveVoiceRecorder.kt",
    "main/java/expo/modules/t3voicetranscription/PcmOutput.kt",
    "main/java/expo/modules/t3voicetranscription/PcmPipe.kt",
    "main/java/expo/modules/t3voicetranscription/VoiceTranscriptionFailure.kt",
    "test/java/expo/modules/t3voicetranscription/GoogleVoiceTranscriberTest.kt",
    "test/java/expo/modules/t3voicetranscription/LivePcmCaptureTest.kt",
    "test/java/expo/modules/t3voicetranscription/LiveVoiceRecorderTest.kt",
    "test/java/expo/modules/t3voicetranscription/PcmReplayTest.kt",
  ].map((path) => `modules/t3-voice-transcription/android/src/${path}`),
  "src/native/voiceRecorder.android.ts",
  "src/native/voiceTranscription.android.test.ts",
  "src/native/voiceTranscription.android.ts",
  // Push, Live Activities and widgets (O8).
  "src/features/agent-awareness/",
  "src/features/settings/SettingsNotificationsRouteScreen.tsx",
  "src/features/settings/SettingsRouteScreen.logic.ts",
  "src/widgets/",
  "modules/t3-agent-notifications/",
  "modules/t3-subscription-widget/",
  "modules/t3-widget-expiry/",
  "plugins/lib/addWidgetAssetCatalog.cjs",
  "plugins/withWidgetLogoAsset.cjs",
  "assets/widget/",
  // OTA updates, crash reports, traces and sourcemap uploads (O3).
  "src/features/updates/",
  "src/features/observability/",
  // Legal pages on upstream's site in a WebView; About links this repository's own instead.
  "src/features/settings/SettingsLegalRouteScreen.tsx",
  "src/features/settings/components/SettingsLegalDocumentRouteScreen.tsx",
  "src/features/settings/lib/legal-document-url.test.ts",
  // Diagnostics held only the OTA crash log, the crash-report opt-in and the traces switch.
  "src/features/diagnostics/",
  "scripts/sourcemap-upload.mts",
  "scripts/upload-sourcemaps.mts",
  // EAS cloud builds and project: this repository builds with xcodebuild and Gradle.
  "eas.json",
  // Android's Material You; the theme is always Noli's (section 9.1).
  "src/lib/materialYouPalette.android.ts",
  "src/lib/materialYouPalette.ts",
  "src/lib/materialYouTheme.android.ts",
  "src/lib/materialYouTheme.ts",
  // Upstream's welcome art and Android icon backgrounds; Noli's mark replaces them (section 9.1).
  "assets/welcome-motion/",
  "assets/welcome.jpg",
  "src/components/ui/WelcomeIntro.tsx",
  "assets/android-icon-background-dev.png",
  "assets/android-icon-background-nightly.png",
  "assets/android-notification-icon.png",
  // Store screenshots come from the brand gallery instead.
  "src/features/showcase/",
].map(mobile);

/** Noli's removed paths, less the phone app and its patches, plus the phone's own cuts. */
export const REMOVED_PATHS: ReadonlyArray<string> = [
  ...Noli.REMOVED_PATHS.filter((path) => path !== "apps/mobile/" && !path.startsWith("patches/")),
  ...MOBILE_REMOVED_PATHS,
];

/** Noli's kept paths, plus this repository's own tools, which name upstream on purpose. */
export const KEPT_PATHS: ReadonlyArray<RegExp> = [
  ...Noli.KEPT_PATHS,
  /^scripts\/lib\/rebrand-table-mobile\.ts$/,
  /^scripts\/(?:import-upstream-mobile|check-outbound)\.ts$/,
  /^\.noli-port\//,
  // How the fork tarballs beside it were built: upstream's forks, branches and pack scripts, and
  // Noli's rebuild of the enriched-markdown fork (its patch edits the fork's pack-t3.mjs).
  /^apps\/mobile\/deps\/(?:README\.md$|enriched-markdown\/)/,
  // Vendored code and third-party notices, kept byte for byte. Of licence and notice files, Noli's
  // kept paths cover only LICENSE* and NOTICE*. A module's copy follows its renamed folder (below).
  /^apps\/mobile\/modules\/[^/]+\/Vendor\//,
  /^apps\/mobile\/(?:modules\/[^/]+|assets\/fonts)\/THIRD_PARTY_NOTICES\.md$/,
];

/**
 * A module's licence, notices and vendored code follow its renamed folder; their names and text
 * stay upstream's (generated C names a macro parameter `t3`).
 */
export const KEPT_PATHS_FOLLOWING_DIRECTORY: ReadonlyArray<RegExp> = [
  /^apps\/mobile\/modules\/[^/]+\/(?:.+\/)?(?:LICENSE|NOTICE)[^/]*$/,
  /^apps\/mobile\/modules\/[^/]+\/Vendor\//,
  /^apps\/mobile\/modules\/[^/]+\/THIRD_PARTY_NOTICES\.md$/,
];

const appConfig = /^apps\/mobile\/app\.config\.ts$/;
const appManifest = /^apps\/mobile\/package\.json$/;

/**
 * Applied ahead of Noli's rules, so they see upstream's text. Each account field is set or
 * deleted here, because the shared rules would turn it into a value that looks right and is
 * wrong, and the identity check cannot see it (none contains "T3"). The import checks that none
 * of them survives (`scripts/import-upstream-mobile.ts`).
 */
export const EXTRA_RULES: ReadonlyArray<Noli.ContentRule> = [
  // React Native codegen prefixes a component's protocol with `RCT`, so its name runs into ours.
  { pattern: /\bRCTT3(?=[A-Z])/g, replacement: "RCTNoli", onlyIn: /^apps\/mobile\// },
  // Exactly 9 bytes, like `localhost`: the tunnel swaps it inside plain-HTTP byte streams.
  // Without this rule, `t3(?=[a-z])` would make it `nolilo.test`.
  { pattern: /(?<![A-Za-z0-9])t3lo\.test(?![A-Za-z0-9])/g, replacement: "noli.test" },
  // The phone keeps its store identity; the shared rule would give `codes.noli`.
  {
    pattern: /\bcom\.t3tools\.t3code\b/g,
    replacement: "codes.noli.mobile",
    onlyIn: /^apps\/mobile\//,
  },
  // Upstream's other reverse-DNS names (Gradle groups, dispatch queue labels) live under the
  // phone's identifier; the shared rule would give `com.noli.*`, a namespace Noli does not own.
  {
    pattern: /\bcom\.t3tools\.(?!t3code\b)/g,
    replacement: "codes.noli.mobile.",
    onlyIn: /^apps\/mobile\//,
  },
  // Podspec homepages and authors: the shared rules would give `noli.com`, a domain Noli does
  // not own, and an address nobody reads.
  {
    pattern: /(['"])https:\/\/t3tools\.com\1/g,
    replacement: "$1https://github.com/MelonSmasher/noli-mobile$1",
    onlyIn: /^apps\/mobile\/.*\.podspec$/,
  },
  {
    pattern: /\{ (['"])T3 Tools\1 => (['"])hello@t3tools\.com\2 \}/g,
    replacement: "$1MelonSmasher$1",
    onlyIn: /^apps\/mobile\/.*\.podspec$/,
  },
  // The share extension keeps old Noli Mobile's identifier (decision 6), not upstream's `.sharing`.
  {
    pattern: /extensionBundleIdentifier: `\$\{iosBundleIdentifier\}\.sharing`/g,
    replacement: "extensionBundleIdentifier: `${iosBundleIdentifier}.expo-sharing-extension`",
    onlyIn: appConfig,
  },
  // The Expo slug.
  { pattern: /\bslug: "t3-code"/g, replacement: 'slug: "noli-mobile"', onlyIn: appConfig },
  // T3's EAS project and owner, and its OTA updates channel (O3: nothing updates over the air).
  { pattern: /^ *projectId: "[0-9a-f-]{36}",\n/gm, replacement: "", onlyIn: appConfig },
  {
    pattern:
      /^ {2}updates: \{\n(?: {4}[^\n]*\n)*? {4}url: "https:\/\/u\.expo\.dev\/[0-9a-f-]{36}",\n(?: {4}[^\n]*\n)* {2}\},\n/gm,
    replacement: "",
    onlyIn: appConfig,
  },
  { pattern: /^ *owner: "pingdotgg",\n/gm, replacement: "", onlyIn: appConfig },
  // T3's Apple team: the team comes from the environment, as in old Noli Mobile.
  {
    pattern: /^( *)appleTeamId: "[A-Z0-9]{10}",\n/gm,
    replacement:
      "$1...(repoEnv.NOLI_IOS_TEAM_ID ? { appleTeamId: repoEnv.NOLI_IOS_TEAM_ID } : {}),\n",
    onlyIn: appConfig,
  },
  // Clerk's relying party and T3's hosted app: associated domains and the verified link filter.
  { pattern: /^ *relyingParty: "clerk\.t3\.codes",\n/gm, replacement: "", onlyIn: appConfig },
  {
    pattern:
      /^\/\/ Copied thread links open the app\.[^\n]*\nconst HOSTED_APP_HOST = "app\.t3\.codes";\n/gm,
    replacement: "",
    onlyIn: appConfig,
  },
  {
    pattern:
      /^ *associatedDomains: \[\n(?: *`(?:applinks|webcredentials):\$\{(?:variant\.relyingParty|HOSTED_APP_HOST)\}`,\n)+ *\],\n/gm,
    replacement: "",
    onlyIn: appConfig,
  },
  {
    pattern:
      /^ *intentFilters: \[\n *\{\n *action: "VIEW",\n *autoVerify: true,\n *data: \[\{ scheme: "https", host: HOSTED_APP_HOST, pathPrefix: "\/threads\/" \}\],\n *category: \["BROWSABLE", "DEFAULT"\],\n *\},\n *\],\n/gm,
    replacement: "",
    onlyIn: appConfig,
  },
  // The dependencies and scripts of what section 3.3 drops: Clerk and its auth session, push, OTA
  // updates, crash reports, widgets, sourcemap uploads to R2, and EAS builds and environments.
  {
    pattern:
      /^ *"(?:@clerk\/expo|@clerk\/expo-native-components|expo-auth-session|expo-notifications|expo-observe|expo-updates|expo-widgets|aws4fetch)": "[^"\n]*",\n/gm,
    replacement: "",
    onlyIn: appManifest,
  },
  {
    pattern:
      /^ *"(?:eas[:-][^"\n]*|dev:client:preview(?:-env)?|showcase|screenshots)": "[^\n]*",\n/gm,
    replacement: "",
    onlyIn: appManifest,
  },
  { pattern: /^ *"expo-notifications",\n/gm, replacement: "", onlyIn: appManifest },
  // GT scans the app and Noli's packages; the Nitro app is not carried.
  {
    pattern: /,\n *"!?\.\.\/mobile-nitro\/src\/[^"\n]*"/g,
    replacement: "",
    onlyIn: /^apps\/mobile\/gt\.config\.json$/,
  },
];

// None: a rename in the upstream tree would re-key against upstream's renamed packages. The
// catalogs are renamed as text and re-keyed in this repository (import-upstream-mobile.ts, step 3).
export const I18N_APPS: ReadonlyArray<{ readonly dir: string; readonly catalogs: string }> = [];

/**
 * What `check-identity --built` scans: the JavaScript bundles Metro writes before Hermes compiles
 * them, and the prebuilt native projects' plists (converted to text first), project files,
 * manifests and string resources.
 */
export const BUILT_ROOTS: ReadonlyArray<string> = [
  "apps/mobile/dist",
  "apps/mobile/ios",
  "apps/mobile/android/app/src/main",
];
export const BUILT_EXTENSIONS =
  /\.(?:js|jsbundle|bundle|json|plist|pbxproj|entitlements|xml|strings)$/;
/**
 * The generated licence list Metro inlines: its records credit where each package came from, the
 * react-native-screens fork included, which `--built` counts as credit, not identity.
 */
export const BUILT_LICENCE_RECORDS: ReadonlyArray<string> = [
  "apps/mobile/.generated/third-party-licenses/index.js",
];
