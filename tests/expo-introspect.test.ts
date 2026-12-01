/** @jest-environment node */
// Resolves the native config the way store tooling does, with
// `expo config --type introspect`, for every variant. The
// Info.plist and AndroidManifest assertions read that output, so they see what
// the config plugins produce rather than the input app.config.ts. Negative
// controls at the end inject the faults these tests guard against through
// tests/fixtures/introspect.cjs, which leaves the checkout untouched.
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const projectRoot = path.resolve(__dirname, "..");
const expoCli = path.join(projectRoot, "node_modules", "expo", "bin", "cli");
const introspectWithFaults = path.join(projectRoot, "tests", "fixtures", "introspect.cjs");
const CHILD_ENV = { CI: "1", EXPO_NO_TELEMETRY: "1" };
const FINGERPRINT_FILES = ["ios", "android"].map((dir) =>
  path.join(projectRoot, dir, "noli-native-fingerprint.json"),
);

type ManifestEntry = { $: Record<string, string> };
type Introspected = {
  _internal: {
    modResults: {
      ios: { infoPlist: Record<string, unknown> };
      android: {
        manifest: { manifest: { application: { "meta-data"?: ManifestEntry[] }[] } };
      };
    };
  };
};

const VARIANTS = [
  ["development", "Noli Dev", "noli-dev", "codes.noli.mobile.dev"],
  ["preview", "Noli Preview", "noli-preview", "codes.noli.mobile.preview"],
  ["production", "Noli", "noli", "codes.noli.mobile"],
] as const;

/** `expo config --type introspect --json` through the Expo CLI. */
async function introspect(variant: string): Promise<Introspected> {
  const { stdout } = await run(
    process.execPath,
    [expoCli, "config", "--type", "introspect", "--json"],
    {
      cwd: projectRoot,
      env: { ...process.env, ...CHILD_ENV, APP_VARIANT: variant },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return JSON.parse(stdout) as Introspected;
}

/** The same introspection with a fault injected (tests/fixtures/introspect.cjs). */
function introspectWith(variant: string, flags: string[]) {
  return run(process.execPath, [introspectWithFaults, ...flags], {
    cwd: projectRoot,
    env: { ...process.env, ...CHILD_ENV, APP_VARIANT: variant },
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Export compliance is declared in the Info.plist so App Store Connect does
 * not ask per build. The app's encryption is standard algorithms only and the
 * App Store release excludes France, which App Store Connect answers with
 * "no documents needed", i.e. `false`. A missing key
 * would make every build wait on the per-build questions.
 */
function expectExportComplianceDeclared(infoPlist: Record<string, unknown>) {
  expect(infoPlist.ITSAppUsesNonExemptEncryption).toBe(false);
}

/**
 * The app never asks for photo library access (PHPicker needs none), but
 * expo-image-picker's binary references the API, and App Store processing
 * refuses a build whose Info.plist has no purpose string for it (ITMS-90683).
 */
function expectPhotoLibraryPurpose(infoPlist: Record<string, unknown>) {
  expect(infoPlist.NSPhotoLibraryUsageDescription).toEqual(expect.stringMatching(/\S/));
}

const snapshotFingerprintFiles = () =>
  FINGERPRINT_FILES.map((file) => (existsSync(file) ? readFileSync(file, "utf8") : null));

let before: (string | null)[];
const results: Record<string, Introspected> = {};

beforeAll(async () => {
  before = snapshotFingerprintFiles();
  await Promise.all(
    VARIANTS.map(async ([variant]) => {
      results[variant] = await introspect(variant);
    }),
  );
}, 180_000);

describe.each(VARIANTS)("expo config --type introspect (%s)", (variant, name, scheme, id) => {
  const infoPlist = () => results[variant]!._internal.modResults.ios.infoPlist;

  it("resolves the variant's Info.plist identity", () => {
    expect(infoPlist().CFBundleDisplayName).toBe(name);
    expect(infoPlist().CFBundleURLTypes).toContainEqual({ CFBundleURLSchemes: [scheme, id] });
  });

  it("declares its export compliance answer", () => {
    expectExportComplianceDeclared(infoPlist());
  });

  it("declares the photo library purpose string App Store processing requires", () => {
    expectPhotoLibraryPurpose(infoPlist());
  });

  it("locks the phone to portrait", () => {
    expect(infoPlist().UISupportedInterfaceOrientations).toEqual([
      "UIInterfaceOrientationPortrait",
      "UIInterfaceOrientationPortraitUpsideDown",
    ]);
  });

  it("embeds a native fingerprint in the Info.plist and the manifest", () => {
    expect(infoPlist().NOLI_NATIVE_FINGERPRINT).toMatch(/^[a-f0-9]{40,64}$/);
    const metaData =
      results[variant]!._internal.modResults.android.manifest.manifest.application[0]?.[
        "meta-data"
      ] ?? [];
    const entries = metaData.filter(
      (entry) => entry.$["android:name"] === "NOLI_NATIVE_FINGERPRINT",
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.$["android:value"]).toMatch(/^[a-f0-9]{40,64}$/);
  });
});

describe("negative controls", () => {
  it("the fault harness alone reproduces the CLI's output exactly (positive control)", async () => {
    const { stdout } = await introspectWith("preview", []);
    expect(JSON.parse(stdout)).toEqual(results.preview);
  }, 120_000);

  it("fails with the original ENOENT when withNativeFingerprint writes its file while introspecting", async () => {
    await expect(introspectWith("preview", ["--restore-fingerprint-write"])).rejects.toMatchObject({
      stderr: expect.stringMatching(
        /ENOENT: no such file or directory, open '[^']+\/ios\/noli-native-fingerprint\.json'/,
      ),
    });
  }, 120_000);

  it("fails the export-compliance assertion when app.config.ts loses the declaration", async () => {
    const { stdout } = await introspectWith("preview", ["--drop-non-exempt-encryption"]);
    const infoPlist = (JSON.parse(stdout) as Introspected)._internal.modResults.ios.infoPlist;
    expect(infoPlist).not.toHaveProperty("ITSAppUsesNonExemptEncryption");
    expect(() => expectExportComplianceDeclared(infoPlist)).toThrow();
  }, 120_000);

  it("fails the photo library assertion when expo-image-picker drops the purpose string", async () => {
    const { stdout } = await introspectWith("preview", ["--photos-permission-off"]);
    const infoPlist = (JSON.parse(stdout) as Introspected)._internal.modResults.ios.infoPlist;
    expect(infoPlist).not.toHaveProperty("NSPhotoLibraryUsageDescription");
    expect(() => expectPhotoLibraryPurpose(infoPlist)).toThrow();
  }, 120_000);
});

it("writes no native file while introspecting", () => {
  expect(snapshotFingerprintFiles()).toEqual(before);
});
