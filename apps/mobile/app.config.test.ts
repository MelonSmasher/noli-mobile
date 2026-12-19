import { EVERGRUV_THEME } from "@noli/shared/themePalettes";
import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "codes.noli.mobile"],
  ["production", "codes.noli.mobile"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Nothing is hosted for the phone: no verified links and no associated domains.
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.android?.intentFilters).toBeUndefined();
});

it("numbers store builds from the version, within what both stores accept", async () => {
  const { storeBuildNumber } = await import("./app.config.ts");
  expect(storeBuildNumber("0.2.0")).toBe(200);
  expect(storeBuildNumber("1.12.3")).toBe(11203);
  expect(() => storeBuildNumber("0.0.0")).toThrow("outside the stores");
  expect(() => storeBuildNumber("210001.0.0")).toThrow("outside the stores");
  expect(() => storeBuildNumber("0.100.0")).toThrow("major.minor.patch");
});

it("paints the splash on Evergruv's canvas in light and dark", async () => {
  const config = await loadConfig(undefined);
  const splash = config.plugins?.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === "expo-splash-screen",
  ) as [string, { backgroundColor: string; dark: { backgroundColor: string } }] | undefined;
  expect(splash?.[1].backgroundColor).toBe(EVERGRUV_THEME.colors.canvas);
  expect(splash?.[1].dark.backgroundColor).toBe(EVERGRUV_THEME.variants?.dark?.canvas);
});
