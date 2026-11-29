/** @jest-environment node */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ExpoConfig } from "expo/config";
import { withEntitlementsPlist, type ModConfig } from "expo/config-plugins";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withoutIosPersonalTeamCapabilities = require("../plugins/withoutIosPersonalTeamCapabilities.cjs");

type EntitlementsMod = NonNullable<NonNullable<ModConfig["ios"]>["entitlements"]>;

async function runEntitlementsMod(
  config: ExpoConfig & Pick<ModConfig, never> & { mods?: { ios?: ModConfig["ios"] } },
  entitlements: Record<string, unknown>,
) {
  const mod = config.mods?.ios?.entitlements as EntitlementsMod;
  const result = await mod({
    ...config,
    modResults: entitlements,
    modRequest: {
      projectRoot: "/project",
      platformProjectRoot: "/project/ios",
      modName: "entitlements",
      platform: "ios",
      introspect: false,
      nextMod: async (next) => next,
    },
  } as Parameters<EntitlementsMod>[0]);
  return result.modResults;
}

describe("withoutIosPersonalTeamCapabilities", () => {
  it("removes every entitlement a Personal Team cannot sign and keeps the rest", async () => {
    const config: ExpoConfig = withoutIosPersonalTeamCapabilities({
      name: "Noli",
      slug: "noli-mobile",
    });
    const entitlements = await runEntitlementsMod(config, {
      "aps-environment": "development",
      "com.apple.developer.associated-domains": ["applinks:noli.codes"],
      "com.apple.developer.applesignin": ["Default"],
      "com.apple.security.application-groups": ["group.codes.noli.mobile"],
      "keychain-access-groups": ["$(AppIdentifierPrefix)codes.noli.mobile"],
    });
    expect(entitlements).toEqual({
      "keychain-access-groups": ["$(AppIdentifierPrefix)codes.noli.mobile"],
    });
  });

  it("strips entitlements added by plugins registered after it", async () => {
    // app.config.ts registers it first; Expo then runs its mod after the others.
    const config: ExpoConfig = withEntitlementsPlist(
      withoutIosPersonalTeamCapabilities({ name: "Noli", slug: "noli-mobile" }),
      (modConfig) => {
        modConfig.modResults["com.apple.security.application-groups"] = ["group.codes.noli.mobile"];
        return modConfig;
      },
    );
    expect(await runEntitlementsMod(config, { "aps-environment": "development" })).toEqual({});
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withAndroidPredictiveBackCompat = require("../plugins/withAndroidPredictiveBackCompat.cjs");

type MainActivityMod = NonNullable<NonNullable<ModConfig["android"]>["mainActivity"]>;

const SDK58_MAIN_ACTIVITY = readFileSync(
  path.join(__dirname, "fixtures", "MainActivity.sdk58.kt"),
  "utf8",
);

async function runMainActivityMod(config: ExpoConfig, contents: string) {
  const mods = (config as { mods?: { android?: ModConfig["android"] } }).mods;
  const mod = mods?.android?.mainActivity as MainActivityMod;
  const result = await mod({
    ...config,
    modResults: { path: "MainActivity.kt", language: "kt", contents },
    modRequest: {
      projectRoot: "/project",
      platformProjectRoot: "/project/android",
      modName: "mainActivity",
      platform: "android",
      introspect: false,
      nextMod: async (next) => next,
    },
  } as Parameters<MainActivityMod>[0]);
  return result.modResults.contents;
}

const predictiveConfig = (enabled: boolean): ExpoConfig =>
  withAndroidPredictiveBackCompat({
    name: "Noli",
    slug: "noli-mobile",
    android: { predictiveBackGestureEnabled: enabled },
  });

describe("withAndroidPredictiveBackCompat", () => {
  it("routes back to JS on Android 13-15 and keeps the default back from re-entering it", async () => {
    const out = await runMainActivityMod(predictiveConfig(true), SDK58_MAIN_ACTIVITY);
    expect(out).toContain("import androidx.activity.OnBackPressedCallback");
    expect(out).toMatch(
      /super\.onCreate\(null\)\n\s+if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.TIRAMISU && Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.BAKLAVA\) \{\n\s+onBackPressedDispatcher\.addCallback\(this, predictiveBackCompatCallback\)/,
    );
    // The default back action runs with the callback disabled, then re-enables it.
    expect(out).toMatch(
      /override fun invokeDefaultOnBackPressed\(\) \{\n\s+predictiveBackCompatCallback\.isEnabled = false\n\s+try \{\n\s+invokeDefaultOnBackPressedLegacy\(\)\n\s+\} finally \{\n\s+predictiveBackCompatCallback\.isEnabled = true/,
    );
  });

  it("is idempotent across repeated prebuilds", async () => {
    const once = await runMainActivityMod(predictiveConfig(true), SDK58_MAIN_ACTIVITY);
    expect(await runMainActivityMod(predictiveConfig(true), once)).toBe(once);
  });

  it("leaves MainActivity alone when predictive back is off", () => {
    expect((predictiveConfig(false) as { mods?: unknown }).mods).toBeUndefined();
  });

  it("fails loudly when the Expo template no longer has its anchors", async () => {
    const changed = SDK58_MAIN_ACTIVITY.replace(
      "super.onCreate(null)",
      "super.onCreate(savedInstanceState)",
    );
    await expect(runMainActivityMod(predictiveConfig(true), changed)).rejects.toThrow(
      /could not find the super\.onCreate call/,
    );
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withNoBackupStorage = require("../plugins/withNoBackupStorage.cjs");

type ManifestMod = NonNullable<NonNullable<ModConfig["android"]>["manifest"]>;

async function runManifestMod(applicationAttributes: Record<string, string>) {
  const config = withNoBackupStorage({ name: "Noli", slug: "noli-mobile" }) as ExpoConfig & {
    mods?: { android?: ModConfig["android"] };
  };
  const mod = config.mods?.android?.manifest as ManifestMod;
  const result = await mod({
    ...config,
    modResults: {
      manifest: {
        $: {},
        application: [{ $: { "android:name": ".MainApplication", ...applicationAttributes } }],
      },
    },
    modRequest: {
      projectRoot: "/project",
      platformProjectRoot: "/project/android",
      modName: "manifest",
      platform: "android",
      introspect: false,
      nextMod: async (next: unknown) => next,
    },
  } as unknown as Parameters<ManifestMod>[0]);
  return result.modResults.manifest.application?.[0]?.$;
}

describe("withNoBackupStorage", () => {
  it("points Auto Backup and data extraction at its rules", async () => {
    expect(await runManifestMod({})).toMatchObject({
      "android:fullBackupContent": "@xml/noli_backup_rules",
      "android:dataExtractionRules": "@xml/noli_data_extraction_rules",
    });
  });

  it("excludes every domain from backup, cloud backup and device transfer", () => {
    const exclusions = (xml: string) =>
      [...xml.matchAll(/<exclude domain="([a-z_]+)" path="\." \/>/g)].map((match) => match[1]);
    const all = withNoBackupStorage.DOMAINS as string[];
    expect(all).toEqual(
      expect.arrayContaining(["root", "file", "database", "sharedpref", "external"]),
    );
    expect(exclusions(withNoBackupStorage.BACKUP_RULES_XML)).toEqual(all);
    const extraction = withNoBackupStorage.EXTRACTION_RULES_XML as string;
    for (const section of ["cloud-backup", "device-transfer"]) {
      const body = extraction.split(`<${section}>`)[1]?.split(`</${section}>`)[0] ?? "";
      expect(exclusions(body)).toEqual(all);
    }
    expect(extraction).not.toMatch(/<include /);
  });

  it("refuses to replace another plugin's backup rules silently", async () => {
    await expect(
      runManifestMod({ "android:dataExtractionRules": "@xml/secure_store_data_extraction_rules" }),
    ).rejects.toThrow(/merge those rules/);
  });
});

jest.mock("expo/fingerprint", () => ({
  createFingerprintAsync: async () => ({ hash: "b33daa9ca816e0d5804894e0933ea5d9f4d632a8" }),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const withNativeFingerprint = require("../plugins/withNativeFingerprint.cjs");

type InfoPlistMod = NonNullable<NonNullable<ModConfig["ios"]>["infoPlist"]>;

describe("withNativeFingerprint", () => {
  let projectRoot: string;
  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(tmpdir(), "fingerprint-plugin-"));
  });
  afterEach(() => rmSync(projectRoot, { recursive: true, force: true }));

  async function runInfoPlistMod(introspect: boolean) {
    const config = withNativeFingerprint({ name: "Noli", slug: "noli-mobile" }) as ExpoConfig & {
      mods?: { ios?: ModConfig["ios"] };
    };
    const mod = config.mods?.ios?.infoPlist as InfoPlistMod;
    const result = await mod({
      ...config,
      modResults: {},
      modRequest: {
        projectRoot,
        platformProjectRoot: path.join(projectRoot, "ios"),
        modName: "infoPlist",
        platform: "ios",
        introspect,
        nextMod: async (next: unknown) => next,
      },
    } as unknown as Parameters<InfoPlistMod>[0]);
    return result.modResults;
  }

  it("reports the hash but writes nothing when introspecting without ios/", async () => {
    expect(await runInfoPlistMod(true)).toEqual({
      NOLI_NATIVE_FINGERPRINT: "b33daa9ca816e0d5804894e0933ea5d9f4d632a8",
    });
    expect(readdirSync(projectRoot)).toEqual([]);
  });

  it("records the hash next to the generated project during prebuild", async () => {
    mkdirSync(path.join(projectRoot, "ios"));
    await runInfoPlistMod(false);
    expect(
      JSON.parse(
        readFileSync(path.join(projectRoot, "ios", "noli-native-fingerprint.json"), "utf8"),
      ),
    ).toEqual({ platform: "ios", hash: "b33daa9ca816e0d5804894e0933ea5d9f4d632a8" });
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withNativeVariant = require("../plugins/withNativeVariant.cjs");

type DangerousMod = (config: { modRequest: Record<string, unknown> }) => Promise<unknown>;

describe("withNativeVariant", () => {
  let projectRoot: string;
  beforeEach(() => {
    projectRoot = mkdtempSync(path.join(tmpdir(), "variant-plugin-"));
  });
  afterEach(() => rmSync(projectRoot, { recursive: true, force: true }));

  async function runDangerous(platform: "ios" | "android", introspect: boolean) {
    const config = withNativeVariant({
      name: "Noli",
      slug: "noli-mobile",
      extra: { appVariant: "preview" },
    }) as ExpoConfig & { mods?: Record<string, { dangerous?: DangerousMod }> };
    const mod = config.mods?.[platform]?.dangerous as DangerousMod;
    await mod({
      ...config,
      modRequest: {
        projectRoot,
        platformProjectRoot: path.join(projectRoot, platform),
        modName: "dangerous",
        platform,
        introspect,
        nextMod: async (next: unknown) => next,
      },
    } as Parameters<DangerousMod>[0]);
  }

  it("records the prebuild's variant next to each generated project", async () => {
    for (const platform of ["ios", "android"] as const) {
      mkdirSync(path.join(projectRoot, platform));
      await runDangerous(platform, false);
      expect(
        JSON.parse(
          readFileSync(path.join(projectRoot, platform, "noli-native-variant.json"), "utf8"),
        ),
      ).toEqual({ platform, variant: "preview" });
    }
  });

  it("writes nothing when introspecting", async () => {
    await runDangerous("ios", true);
    expect(readdirSync(projectRoot)).toEqual([]);
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withRadioAudio = require("../plugins/withRadioAudio.cjs");

/** The Podfile mod withPodfile registers (missing from ModConfig's typing). */
type PodfileMod = (config: {
  modResults: { path: string; language: string; contents: string };
  modRequest: Record<string, unknown>;
}) => Promise<{ modResults: { contents: string } }>;

describe("withRadioAudio", () => {
  const config = (): ExpoConfig & { mods?: { ios?: ModConfig["ios"] } } =>
    withRadioAudio({ name: "Noli", slug: "noli-mobile" });

  async function runInfoPlist(plist: Record<string, unknown>) {
    const mod = config().mods?.ios?.infoPlist as InfoPlistMod;
    const result = await mod({
      ...config(),
      modResults: plist,
      modRequest: {
        projectRoot: "/project",
        platformProjectRoot: "/project/ios",
        modName: "infoPlist",
        platform: "ios",
        introspect: false,
        nextMod: async (next) => next,
      },
    } as Parameters<InfoPlistMod>[0]);
    return result.modResults;
  }

  it("adds the audio background mode once and keeps other modes", async () => {
    expect((await runInfoPlist({})).UIBackgroundModes).toEqual(["audio"]);
    expect((await runInfoPlist({ UIBackgroundModes: ["fetch"] })).UIBackgroundModes).toEqual([
      "fetch",
      "audio",
    ]);
    expect((await runInfoPlist({ UIBackgroundModes: ["audio"] })).UIBackgroundModes).toEqual([
      "audio",
    ]);
  });

  it("declares NoliRadio's test spec before use_expo_modules! exactly once", async () => {
    const mod = (config().mods?.ios as Record<string, unknown> | undefined)?.podfile as PodfileMod;
    const run = async (contents: string) =>
      (
        await mod({
          ...config(),
          modResults: { path: "Podfile", language: "rb", contents },
          modRequest: {
            projectRoot: "/project",
            platformProjectRoot: "/project/ios",
            modName: "podfile",
            platform: "ios",
            introspect: false,
            nextMod: async (next: unknown) => next,
          },
        } as Parameters<PodfileMod>[0])
      ).modResults.contents;
    const podfile = "target 'Noli' do\n  use_expo_modules!\nend\n";
    const once = await run(podfile);
    expect(once).toMatch(
      /pod 'NoliRadio', :path => '\.\.\/modules\/noli-radio', :testspecs => \['Tests'\][^\n]*\n {2}use_expo_modules!/,
    );
    expect(await run(once)).toBe(once);
    await expect(run("target 'Noli' do\nend\n")).rejects.toThrow(/no use_expo_modules!/);
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withGradleMemory = require("../plugins/withGradleMemory.cjs");

type GradlePropertiesMod = NonNullable<NonNullable<ModConfig["android"]>["gradleProperties"]>;

describe("withGradleMemory", () => {
  async function runGradleProperties(properties: unknown[]) {
    const config = withGradleMemory({ name: "Noli", slug: "noli-mobile" }) as ExpoConfig & {
      mods?: { android?: ModConfig["android"] };
    };
    const mod = config.mods?.android?.gradleProperties as GradlePropertiesMod;
    const result = await mod({
      ...config,
      modResults: properties,
      modRequest: {
        projectRoot: "/project",
        platformProjectRoot: "/project/android",
        modName: "gradleProperties",
        platform: "android",
        introspect: false,
        nextMod: async (next: unknown) => next,
      },
    } as unknown as Parameters<GradlePropertiesMod>[0]);
    return result.modResults;
  }

  it("replaces the template's daemon heap in place and caps the workers", async () => {
    expect(
      await runGradleProperties([
        { type: "comment", value: " Specifies the JVM arguments used for the daemon process." },
        {
          type: "property",
          key: "org.gradle.jvmargs",
          value: "-Xmx2048m -XX:MaxMetaspaceSize=512m",
        },
        { type: "property", key: "org.gradle.parallel", value: "true" },
      ]),
    ).toEqual([
      { type: "comment", value: " Specifies the JVM arguments used for the daemon process." },
      { type: "property", key: "org.gradle.jvmargs", value: "-Xmx4g -XX:MaxMetaspaceSize=1g" },
      { type: "property", key: "org.gradle.parallel", value: "true" },
      { type: "property", key: "org.gradle.workers.max", value: "8" },
    ]);
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withNoliShareExtension = require("../plugins/withNoliShareExtension.cjs");

describe("withNoliShareExtension", () => {
  async function runDangerous(config: ExpoConfig, platformProjectRoot: string) {
    const mods = (config as { mods?: { ios?: Record<string, unknown> } }).mods;
    const mod = mods?.ios?.dangerous as (config: unknown) => Promise<unknown>;
    return mod({
      ...config,
      modResults: null,
      modRequest: {
        projectRoot: "/project",
        platformProjectRoot,
        modName: "dangerous",
        platform: "ios",
        introspect: false,
        nextMod: async (next: unknown) => next,
      },
    });
  }

  it("replaces expo-sharing's controller with Noli's, which does no networking", async () => {
    const ios = mkdtempSync(path.join(tmpdir(), "share-ext-"));
    try {
      const target = path.join(ios, withNoliShareExtension.TARGET);
      mkdirSync(target);
      const controller = path.join(target, "ShareIntoViewController.swift");
      writeFileSync(controller, "// expo-sharing template");
      await runDangerous(withNoliShareExtension({ name: "Noli", slug: "noli-mobile" }), ios);
      const swift = readFileSync(controller, "utf8");
      expect(swift).toBe(readFileSync(withNoliShareExtension.SOURCE, "utf8"));
      // The extension never reaches the network: no URL loading, sockets or Network framework.
      expect(swift).not.toMatch(
        /URLSession|NSURLConnection|NWConnection|NWPathMonitor|import Network|CFNetwork|CFSocket|Data\(contentsOf|String\(contentsOf/,
      );
      expect(swift).toContain("completeUntilFirstUserAuthentication");
      // The App Group's Shares/ holds plaintext until Noli imports it: never backed up.
      expect(swift).toMatch(/try excludeFromBackup\(shares\)/);
      expect(swift).toContain("isExcludedFromBackup = true");
      // Text past the app's bound is listed as left out, not committed to fail the import.
      expect(swift).toMatch(/text\.utf16\.count > maxTextUnits/);
      expect(swift).toContain("private static let maxTextUnits = 1024 * 1024");
    } finally {
      rmSync(ios, { recursive: true, force: true });
    }
  });

  it("fails when expo-sharing has not written the extension", async () => {
    const ios = mkdtempSync(path.join(tmpdir(), "share-ext-"));
    try {
      await expect(
        runDangerous(withNoliShareExtension({ name: "Noli", slug: "noli-mobile" }), ios),
      ).rejects.toThrow(/expo-sharing's ios extension must run first/);
    } finally {
      rmSync(ios, { recursive: true, force: true });
    }
  });
});
