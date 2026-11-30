/** @jest-environment node */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ExpoConfig } from "expo/config";
import { withPlugins, type ModConfig } from "expo/config-plugins";

import {
  APP_VERSION,
  createAppConfig,
  NATIVE_FINGERPRINT_FILE,
  NATIVE_VARIANT_FILE,
  resolveAppVariant,
  storeBuildNumber,
} from "../app.config";

type EntitlementsMod = NonNullable<NonNullable<ModConfig["ios"]>["entitlements"]>;

let projectRoot: string;
beforeEach(() => {
  projectRoot = mkdtempSync(path.join(tmpdir(), "app-config-"));
});
afterEach(() => rmSync(projectRoot, { recursive: true, force: true }));

describe("app variants", () => {
  it.each([
    ["development", "codes.noli.mobile.dev", "noli-dev", "Noli Dev"],
    ["preview", "codes.noli.mobile.preview", "noli-preview", "Noli Preview"],
    ["production", "codes.noli.mobile", "noli", "Noli"],
  ])("%s has its own identifiers so variants install side by side", (variant, id, scheme, name) => {
    const config = createAppConfig({ APP_VARIANT: variant }, projectRoot);
    expect(config.ios?.bundleIdentifier).toBe(id);
    expect(config.android?.package).toBe(id);
    expect(config.scheme).toBe(scheme);
    expect(config.name).toBe(name);
    expect(config.extra?.appVariant).toBe(variant);
  });

  it("defaults to development so an unconfigured build never takes the production id", () => {
    expect(resolveAppVariant(undefined)).toBe("development");
    expect(resolveAppVariant("")).toBe("development");
  });

  it("rejects an unknown variant instead of guessing", () => {
    expect(() => resolveAppVariant("staging")).toThrow(/APP_VARIANT must be/);
  });

  it("never configures OTA updates", () => {
    for (const variant of ["development", "preview", "production"]) {
      expect(createAppConfig({ APP_VARIANT: variant }, projectRoot).updates).toBeUndefined();
    }
  });
});

describe("platform floors", () => {
  // Mesh Core's XCFramework is built for iOS 17.0 and its AAR for API 26; a
  // lower app floor would install where the mesh library cannot load.
  it("declares iOS 17.0 and API 26 for the app, the build properties and the UI test target", () => {
    const config = createAppConfig({ APP_VARIANT: "preview" }, projectRoot);
    expect(config.ios?.deploymentTarget).toBe("17.0");
    const plugin = (name: string) =>
      config.plugins?.find((entry) => Array.isArray(entry) && entry[0] === name) as
        [string, Record<string, unknown>] | undefined;
    expect(plugin("expo-build-properties")?.[1]).toMatchObject({ android: { minSdkVersion: 26 } });
    expect(plugin("./plugins/withIosUiTests.cjs")?.[1]).toEqual({ deploymentTarget: "17.0" });
  });
});

describe("store build numbers", () => {
  it("derives one build number from major.minor.patch", () => {
    expect(storeBuildNumber("0.1.0")).toBe(100);
    expect(storeBuildNumber("0.1.1")).toBe(101);
    expect(storeBuildNumber("0.2.0")).toBe(200);
    expect(storeBuildNumber("1.0.0")).toBe(10000);
    expect(storeBuildNumber("12.99.99")).toBe(129999);
  });

  it("refuses versions whose number could collide or is not a store version", () => {
    for (const version of ["0.100.0", "0.1.100", "0.2.0-rc.1", "1.0", "01.0.0", "v1.0.0", ""]) {
      expect(() => storeBuildNumber(version)).toThrow(/major\.minor\.patch/);
    }
  });

  it("refuses a version above Google Play's largest versionCode", () => {
    expect(storeBuildNumber("210000.0.0")).toBe(2_100_000_000);
    expect(() => storeBuildNumber("210000.0.1")).toThrow(/above Google Play's 2100000000/);
  });

  it.each(["development", "preview", "production"])(
    "gives %s the version's Android versionCode and iOS build number",
    (variant) => {
      const config = createAppConfig({ APP_VARIANT: variant }, projectRoot);
      expect(config.version).toBe(APP_VERSION);
      expect(config.android?.versionCode).toBe(storeBuildNumber(APP_VERSION));
      expect(config.ios?.buildNumber).toBe(String(storeBuildNumber(APP_VERSION)));
    },
  );

  it("keeps package.json on the same version", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
    );
    expect(manifest).toMatchObject({ version: APP_VERSION });
  });
});

describe("v1 phone layout", () => {
  it("explains Local Network access with the specified copy", () => {
    expect(createAppConfig({}, projectRoot).ios?.infoPlist?.NSLocalNetworkUsageDescription).toBe(
      "Noli connects directly to your machines on this network when possible. Otherwise it uses Tailscale relays.",
    );
  });

  it("locks phones to portrait and does not offer an iPad layout yet (#8)", () => {
    const config = createAppConfig({}, projectRoot);
    expect(config.orientation).toBe("portrait");
    expect(config.ios?.supportsTablet).toBe(false);
  });

  it("opts into Android predictive back with the JS back-handling compat plugin", () => {
    const config = createAppConfig({}, projectRoot);
    expect(config.android?.predictiveBackGestureEnabled).toBe(true);
    expect(config.plugins).toContain("./plugins/withAndroidPredictiveBackCompat.cjs");
  });
});

describe("protected storage", () => {
  it("turns off Android backup in every variant", () => {
    for (const variant of ["development", "preview", "production"]) {
      const config = createAppConfig({ APP_VARIANT: variant }, projectRoot);
      expect(config.android?.allowBackup).toBe(false);
    }
  });
});

describe("iOS signing team", () => {
  const STRIP = "./plugins/withoutIosPersonalTeamCapabilities.cjs";
  const REPO = path.join(__dirname, "..");
  const ENTITLEMENTS = {
    "aps-environment": "development",
    "com.apple.developer.associated-domains": ["applinks:noli.codes"],
    "com.apple.developer.applesignin": ["Default"],
    "com.apple.security.application-groups": ["group.codes.noli.mobile.preview"],
    "keychain-access-groups": ["$(AppIdentifierPrefix)codes.noli.mobile.preview"],
  };

  /** Every plugin of the evaluated config, then its whole entitlements mod chain. */
  async function signedEntitlements(env: Record<string, string>) {
    const config = createAppConfig({ APP_VARIANT: "preview", ...env }, REPO);
    const withMods = withPlugins(
      { ...config, _internal: { projectRoot: REPO } },
      (config.plugins ?? []) as Parameters<typeof withPlugins>[1],
    ) as ExpoConfig & { mods?: { ios?: ModConfig["ios"] } };
    const mod = withMods.mods?.ios?.entitlements as EntitlementsMod | undefined;
    // No plugin touches entitlements: prebuild writes the declared ones as they are.
    if (!mod) return { ...ENTITLEMENTS };
    const result = await mod({
      ...withMods,
      modResults: { ...ENTITLEMENTS },
      modRequest: {
        projectRoot: REPO,
        platformProjectRoot: path.join(REPO, "ios"),
        modName: "entitlements",
        platform: "ios",
        introspect: false,
        nextMod: async (next: unknown) => next,
      },
    } as unknown as Parameters<EntitlementsMod>[0]);
    return result.modResults;
  }

  it("is off without NOLI_IOS_TEAM_ID", () => {
    const config = createAppConfig({ APP_VARIANT: "development" }, projectRoot);
    expect(config.ios?.appleTeamId).toBeUndefined();
    expect(config.plugins).not.toContain(STRIP);
  });

  it("defaults to a paid team, which keeps push, associated domains, Sign in with Apple and App Groups", async () => {
    const config = createAppConfig(
      { APP_VARIANT: "preview", NOLI_IOS_TEAM_ID: "ABCDE12345" },
      projectRoot,
    );
    expect(config.ios?.appleTeamId).toBe("ABCDE12345");
    expect(config.ios?.bundleIdentifier).toBe("codes.noli.mobile.preview");
    expect(config.plugins).not.toContain(STRIP);
    expect(
      createAppConfig({ NOLI_IOS_TEAM_ID: "ABCDE12345", NOLI_IOS_TEAM_KIND: "paid" }, projectRoot)
        .plugins,
    ).not.toContain(STRIP);
    expect(await signedEntitlements({ NOLI_IOS_TEAM_ID: "ABCDE12345" })).toEqual(ENTITLEMENTS);
  });

  it("strips the paid-only entitlements for a Personal Team, after every other plugin", async () => {
    const config = createAppConfig(
      { APP_VARIANT: "preview", NOLI_IOS_TEAM_ID: "ABCDE12345", NOLI_IOS_TEAM_KIND: "personal" },
      projectRoot,
    );
    expect(config.ios?.appleTeamId).toBe("ABCDE12345");
    // First registered, so its entitlements mod runs last.
    expect(config.plugins?.[0]).toBe(STRIP);
    expect(
      await signedEntitlements({ NOLI_IOS_TEAM_ID: "ABCDE12345", NOLI_IOS_TEAM_KIND: "personal" }),
    ).toEqual({ "keychain-access-groups": ENTITLEMENTS["keychain-access-groups"] });
  });

  it.each(["Paid", "free", "team", "personal team"])("rejects team kind %s", (kind) => {
    expect(() =>
      createAppConfig({ NOLI_IOS_TEAM_ID: "ABCDE12345", NOLI_IOS_TEAM_KIND: kind }, projectRoot),
    ).toThrow(/NOLI_IOS_TEAM_KIND must be paid or personal/);
  });

  it("rejects a team kind or bundle id without a team id", () => {
    for (const env of [
      { NOLI_IOS_TEAM_KIND: "personal" },
      { NOLI_IOS_BUNDLE_ID: "me.example.noli" },
    ]) {
      expect(() => createAppConfig(env, projectRoot)).toThrow(/set NOLI_IOS_TEAM_ID/);
    }
  });

  it("overrides the bundle id only for a Personal Team, leaving Android unchanged", () => {
    const config = createAppConfig(
      {
        APP_VARIANT: "development",
        NOLI_IOS_TEAM_ID: "ABCDE12345",
        NOLI_IOS_TEAM_KIND: "personal",
        NOLI_IOS_BUNDLE_ID: "me.example.noli.dev",
      },
      projectRoot,
    );
    expect(config.ios?.bundleIdentifier).toBe("me.example.noli.dev");
    expect(config.android?.package).toBe("codes.noli.mobile.dev");
    // The paid team owns the real bundle ids; an override there is a mistake.
    expect(() =>
      createAppConfig(
        { NOLI_IOS_TEAM_ID: "ABCDE12345", NOLI_IOS_BUNDLE_ID: "me.example.noli" },
        projectRoot,
      ),
    ).toThrow(/only applies to NOLI_IOS_TEAM_KIND=personal/);
  });

  it.each(["abc", "abcde12345", "ABCDE123456"])("rejects malformed team id %s", (teamId) => {
    expect(() => createAppConfig({ NOLI_IOS_TEAM_ID: teamId }, projectRoot)).toThrow(
      /10-character/,
    );
  });

  it("rejects a malformed bundle id override", () => {
    expect(() =>
      createAppConfig(
        {
          NOLI_IOS_TEAM_ID: "ABCDE12345",
          NOLI_IOS_TEAM_KIND: "personal",
          NOLI_IOS_BUNDLE_ID: "noli",
        },
        projectRoot,
      ),
    ).toThrow(/reverse-DNS/);
  });
});

describe("native fingerprint in the embedded config", () => {
  it("is null for a platform that has not been prebuilt", () => {
    expect(createAppConfig({}, projectRoot).extra?.nativeFingerprint).toEqual({
      ios: null,
      android: null,
    });
  });

  it("carries the hash written by the fingerprint plugin per platform", () => {
    mkdirSync(path.join(projectRoot, "android"));
    writeFileSync(
      path.join(projectRoot, "android", NATIVE_FINGERPRINT_FILE),
      JSON.stringify({ platform: "android", hash: "9b8eecc078cc6a85387848f94bd52f15b13bdc07" }),
    );
    expect(createAppConfig({}, projectRoot).extra?.nativeFingerprint).toEqual({
      ios: null,
      android: "9b8eecc078cc6a85387848f94bd52f15b13bdc07",
    });
  });

  it("fails on a malformed fingerprint file rather than showing a wrong value", () => {
    mkdirSync(path.join(projectRoot, "ios"));
    writeFileSync(path.join(projectRoot, "ios", NATIVE_FINGERPRINT_FILE), "{}");
    expect(() => createAppConfig({}, projectRoot)).toThrow(/malformed/);
  });
});

describe("native variant in the embedded config", () => {
  it("is null for a platform that has not been prebuilt", () => {
    expect(createAppConfig({}, projectRoot).extra?.nativeVariant).toEqual({
      ios: null,
      android: null,
    });
  });

  it("carries the variant the project was prebuilt as when the build phase has no APP_VARIANT", () => {
    for (const platform of ["ios", "android"]) {
      mkdirSync(path.join(projectRoot, platform));
      writeFileSync(
        path.join(projectRoot, platform, NATIVE_VARIANT_FILE),
        JSON.stringify({ platform, variant: "preview" }),
      );
    }
    // Xcode's or Gradle's embedding step evaluates the config without APP_VARIANT.
    const extra = createAppConfig({}, projectRoot).extra;
    expect(extra?.appVariant).toBe("development");
    expect(extra?.nativeVariant).toEqual({ ios: "preview", android: "preview" });
  });

  it("fails on a malformed record rather than reporting a wrong variant", () => {
    mkdirSync(path.join(projectRoot, "android"));
    writeFileSync(
      path.join(projectRoot, "android", NATIVE_VARIANT_FILE),
      JSON.stringify({ platform: "android", variant: "staging" }),
    );
    expect(() => createAppConfig({}, projectRoot)).toThrow(/malformed/);
  });
});

describe("share to draft", () => {
  const SHARE = "./plugins/withNoliShareExtension.cjs";
  const sharing = (config: ExpoConfig) =>
    config.plugins?.find((plugin) => Array.isArray(plugin) && plugin[0] === "expo-sharing") as
      | [string, { ios: { enabled: boolean; appGroupId: string }; android: { enabled: boolean } }]
      | undefined;

  it.each([
    ["an unsigned build", {}],
    ["a paid-team build", { NOLI_IOS_TEAM_ID: "ABCDE12345" }],
  ])("has the iOS extension, with Noli's controller, in %s", (_label, env) => {
    const config = createAppConfig({ APP_VARIANT: "preview", ...env }, projectRoot);
    const plugins = config.plugins ?? [];
    expect(sharing(config)?.[1].ios).toMatchObject({
      enabled: true,
      appGroupId: "group.codes.noli.mobile.preview",
    });
    expect(sharing(config)?.[1].android.enabled).toBe(true);
    // Registered before expo-sharing, so its file copy runs after expo-sharing's template.
    expect(plugins.indexOf(SHARE)).toBeGreaterThanOrEqual(0);
    expect(plugins.indexOf(SHARE)).toBeLessThan(plugins.indexOf(sharing(config)!));
    expect(config.extra?.shareAppGroup).toBe("group.codes.noli.mobile.preview");
  });

  it("has no iOS extension for a Personal Team, which can't sign App Groups", () => {
    const config = createAppConfig(
      { APP_VARIANT: "preview", NOLI_IOS_TEAM_ID: "ABCDE12345", NOLI_IOS_TEAM_KIND: "personal" },
      projectRoot,
    );
    expect(sharing(config)?.[1].ios.enabled).toBe(false);
    expect(config.plugins).not.toContain(SHARE);
    expect(config.extra?.shareAppGroup).toBeNull();
  });

  it("gives each variant its own App Group", () => {
    const groups = ["development", "preview", "production"].map(
      (variant) => createAppConfig({ APP_VARIANT: variant }, projectRoot).extra?.shareAppGroup,
    );
    expect(groups).toEqual([
      "group.codes.noli.mobile.dev",
      "group.codes.noli.mobile.preview",
      "group.codes.noli.mobile",
    ]);
  });
});
