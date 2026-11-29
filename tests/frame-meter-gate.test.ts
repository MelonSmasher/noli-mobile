/** @jest-environment node */
import { readFileSync } from "node:fs";
import path from "node:path";

import type { ExpoConfig } from "expo/config";

import { createAppConfig } from "../app.config";

/* eslint-disable @typescript-eslint/no-require-imports */
const withFrameMeterGate = require("../plugins/withFrameMeterGate.cjs");
const { MODULE, excludeFromPodfile, excludeFromSettings } = withFrameMeterGate;
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.join(__dirname, "..");
const BASE: ExpoConfig = { name: "Noli", slug: "noli-mobile" };

/** Expo SDK 58's generated Podfile and settings.gradle lines the gate edits. */
const PODFILE = "target 'Noli' do\n  use_expo_modules!\n\n  config = use_native_modules!\nend\n";
const SETTINGS =
  'plugins {\n  id("expo-autolinking-settings")\n}\nexpoAutolinking.useExpoModules()\nrootProject.name = "Noli"\n';

describe("frame meter production gate", () => {
  it("names the local module directory autolinking finds", () => {
    expect(MODULE).toBe("noli-frame-meter");
    const config = JSON.parse(
      readFileSync(path.join(ROOT, "modules", MODULE, "expo-module.config.json"), "utf8"),
    );
    expect(config.apple.modules).toEqual(["NoliFrameMeterModule"]);
  });

  it("excludes the module from iOS and Android autolinking", () => {
    expect(excludeFromPodfile(PODFILE)).toContain(`  use_expo_modules!(exclude: ['${MODULE}'])\n`);
    const settings = excludeFromSettings(SETTINGS);
    expect(settings).toContain(
      `expoAutolinking.exclude = ["${MODULE}"]\nexpoAutolinking.useExpoModules()`,
    );
  });

  it("fails the prebuild instead of silently linking the meter when the templates change", () => {
    expect(() => excludeFromPodfile("target 'Noli' do\nend\n")).toThrow(/use_expo_modules!/);
    expect(() => excludeFromPodfile("  use_expo_modules!(flags: {})\n")).toThrow(
      /already has options/,
    );
    expect(() => excludeFromSettings("rootProject.name = 'Noli'\n")).toThrow(/useExpoModules/);
  });

  it("adds the exclusion mods for production only", () => {
    const production = withFrameMeterGate({ ...BASE }, { variant: "production" });
    expect(production.mods?.ios?.dangerous).toBeDefined();
    expect(production.mods?.android?.settingsGradle).toBeDefined();
    for (const variant of ["development", "preview"]) {
      const config = withFrameMeterGate({ ...BASE }, { variant });
      expect(config.mods).toBeUndefined();
    }
  });

  it("is applied with the app's variant", () => {
    for (const variant of ["development", "preview", "production"]) {
      const config = createAppConfig({ APP_VARIANT: variant }, ROOT);
      expect(config.plugins).toContainEqual(["./plugins/withFrameMeterGate.cjs", { variant }]);
    }
  });
});
