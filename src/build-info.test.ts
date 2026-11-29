import type ExpoConstants from "expo-constants";
import { NativeModules, Platform } from "react-native";

import type * as BuildInfo from "./build-info";
import { readBuildInfo } from "./build-info";

const EMBEDDED = "e".repeat(40);
const SERVED = "5".repeat(40);

const config = (fingerprint: string) => ({
  version: "0.1.0",
  extra: {
    appVariant: "development",
    nativeFingerprint: { ios: fingerprint, android: fingerprint },
  },
});

// The ExponentConstants native module: `manifest` is the app config embedded in
// the binary at build time (an object on iOS, a JSON string on Android).
let mockExponentConstants: { manifest?: unknown } = {};
jest.mock("expo-modules-core", () => {
  const actual: { requireOptionalNativeModule: (name: string) => unknown } =
    jest.requireActual("expo-modules-core");
  return {
    ...actual,
    requireOptionalNativeModule: (name: string) =>
      name === "ExponentConstants"
        ? // Unset while the imports above load (jest hoists this factory).
          (mockExponentConstants ?? {})
        : actual.requireOptionalNativeModule(name),
  };
});

afterEach(() => {
  mockExponentConstants = {};
  delete NativeModules.EXDevLauncher;
});

describe("readBuildInfo", () => {
  it("reports the fingerprint embedded for this platform", () => {
    const other = Platform.OS === "ios" ? "android" : "ios";
    const info = readBuildInfo({
      version: "0.1.0",
      extra: {
        appVariant: "development",
        nativeFingerprint: { [Platform.OS]: "abc123", [other]: "def456" },
      },
    });
    expect(info).toEqual({ variant: "development", version: "0.1.0", nativeFingerprint: "abc123" });
  });

  it.each(["development", "preview", "production"])(
    "reports the %s variant the native project was built as, whatever APP_VARIANT the build phase had",
    (variant) => {
      // The native build evaluated app.config.ts without APP_VARIANT: appVariant
      // says development, the native project's record says what it is.
      const info = readBuildInfo({
        version: "0.1.0",
        extra: {
          appVariant: "development",
          nativeVariant: { ios: variant, android: variant },
          nativeFingerprint: { ios: "abc123", android: "abc123" },
        },
      });
      expect(info.variant).toBe(variant);
    },
  );

  it("falls back to appVariant only for a build without the native record", () => {
    expect(
      readBuildInfo({
        extra: { appVariant: "preview", nativeVariant: { ios: null, android: null } },
      }).variant,
    ).toBe("preview");
  });

  it("says nothing is embedded rather than inventing a value", () => {
    expect(readBuildInfo({ extra: {} })).toEqual({
      variant: "unknown",
      version: "unknown",
      nativeFingerprint: null,
    });
    expect(readBuildInfo(null).nativeFingerprint).toBeNull();
  });

  it.each([
    ["an object (iOS)", config(EMBEDDED)],
    ["JSON (Android)", JSON.stringify(config(EMBEDDED))],
  ])(
    "reports the installed binary's fingerprint, not the dev server's, with the embedded config as %s",
    (_form, manifest) => {
      // A dev client after a native change without a reinstall: Metro serves a
      // manifest computed from the new tree, the binary embeds the old one.
      mockExponentConstants = { manifest };
      NativeModules.EXDevLauncher = { manifestString: JSON.stringify(config(SERVED)) };
      // Fresh module instances: expo-constants picks its manifest at load time,
      // so it must load after the native modules above are in place.
      jest.isolateModules(() => {
        const Constants = jest.requireActual<{ default: typeof ExpoConstants }>(
          "expo-constants",
        ).default;
        const served = Constants.expoConfig?.extra?.nativeFingerprint as Record<string, string>;
        expect(served[Platform.OS]).toBe(SERVED);

        const isolated = jest.requireActual<typeof BuildInfo>("./build-info");
        expect(isolated.readBuildInfo().nativeFingerprint).toBe(EMBEDDED);
      });
    },
  );
});
