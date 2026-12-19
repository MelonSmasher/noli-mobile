import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll, describe, expect, it } from "vite-plus/test";

// The lint rule that keeps expo-secure-store items on this device
// (oxlint-plugin-noli-mobile/rules/secure-store-device-only.ts), run through oxlint on fixtures.
const ROOT = NodePath.resolve(import.meta.dirname, "../../..");
const RULE = "noli-mobile(secure-store-device-only)";
const oxlint = NodePath.join(
  NodePath.dirname(
    NodeModule.createRequire(
      NodeModule.createRequire(import.meta.url).resolve("vite-plus/package.json"),
    ).resolve("oxlint/package.json"),
  ),
  "bin/oxlint",
);

const FIXTURES: Record<string, { readonly source: string; readonly reports: number }> = {
  "no-options.ts": {
    source: `import * as SecureStore from "expo-secure-store";
export const read = () => SecureStore.getItemAsync("key");
export const write = () => SecureStore.setItemAsync("key", "value");
export const remove = () => SecureStore.deleteItemAsync("key");
export const readNow = () => SecureStore.getItem("key");
export const writeNow = () => SecureStore.setItem("key", "value");`,
    reports: 5,
  },
  "classes-that-leave.ts": {
    source: `import * as SecureStore from "expo-secure-store";
const syncs = { keychainAccessible: SecureStore.WHEN_UNLOCKED };
export const a = () => SecureStore.setItemAsync("key", "value", syncs);
export const b = () =>
  SecureStore.setItemAsync("key", "value", { keychainAccessible: SecureStore.ALWAYS_THIS_DEVICE_ONLY });
export const c = () => SecureStore.getItemAsync("key", { requireAuthentication: true });
export const d = () => SecureStore.getItemAsync("key", unknownOptions);
export const e = () =>
  SecureStore.setItem("key", "value", { keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY });`,
    reports: 5,
  },
  "named-imports.ts": {
    source: `import { AFTER_FIRST_UNLOCK, setItemAsync as save } from "expo-secure-store";
export const a = () => save("key", "value");
export const b = () => save("key", "value", { keychainAccessible: AFTER_FIRST_UNLOCK });`,
    reports: 2,
  },
  "escapes.ts": {
    source: `import * as SecureStore from "expo-secure-store";
import { setItemAsync } from "expo-secure-store";
const { getItemAsync } = SecureStore;
const save = SecureStore.setItemAsync;
const store = SecureStore;
const write = setItemAsync;
export const a = () => [getItemAsync("key"), save("key", "value"), store, write];`,
    reports: 4,
  },
  "indirect.ts": {
    source: `import * as SecureStore from "expo-secure-store";
export const a = () => SecureStore["setItemAsync"]("key", "value");
export const b = () => SecureStore.setItemAsync.call(null, "key", "value");
export const adapter = { getItem: SecureStore.getItemAsync };`,
    reports: 3,
  },
  "loading.ts": {
    source: `export { setItemAsync } from "expo-secure-store";
export * from "expo-secure-store";
export const a = () => require("expo-secure-store");
export const b = () => import("expo-secure-store");
export type { SecureStoreOptions } from "expo-secure-store";
export function local(require: (name: string) => unknown) {
  return require("expo-secure-store");
}
import * as Deep from "expo-secure-store/build/SecureStore";
import type { SecureStoreOptions } from "expo-secure-store/build/SecureStore.types";
import { requireNativeModule } from "expo";
export const c = () => require(\`expo-secure-store\`);
export const d = () => requireNativeModule("ExpoSecureStore");
import Loaded = require("expo-secure-store");
export const e = [Deep, Loaded];
export type Options = SecureStoreOptions;`,
    reports: 8,
  },
  "wrappers.ts": {
    source: `import * as SecureStore from "expo-secure-store";
import { setItemAsync as save } from "expo-secure-store";
const write = save as (key: string, value: string) => Promise<void>;
export const a = () => write("key", "value");
export const b = () => (SecureStore as typeof SecureStore).setItemAsync("key", "value");
export const c = () => save satisfies unknown;`,
    reports: 3,
  },
  "mutation.ts": {
    source: `import * as SecureStore from "expo-secure-store";
export function a() {
  const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  options.keychainAccessible = SecureStore.WHEN_UNLOCKED;
  return SecureStore.setItemAsync("key", "value", options);
}
export function b() {
  const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  Object.assign(options, { keychainAccessible: SecureStore.WHEN_UNLOCKED });
  return SecureStore.setItemAsync("key", "value", options);
}
export function c() {
  const { options } = {
    options: { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY },
  };
  return SecureStore.setItemAsync("key", "value", options);
}
export function d() {
  const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  return [SecureStore.getItemAsync("key", options), SecureStore.deleteItemAsync("key", options)];
}`,
    reports: 3,
  },
  "scope.ts": {
    source: `import * as SecureStore from "expo-secure-store";
export function first() {
  const options = {};
  return SecureStore.setItemAsync("key", "value", options);
}
export function second() {
  const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  return SecureStore.setItemAsync("key", "value", options);
}
const shared = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export function third(shared: object) {
  return SecureStore.setItemAsync("key", "value", shared);
}
let mutable = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export const fourth = () => SecureStore.setItemAsync("key", "value", mutable);
export const used = shared;
mutable = {};
export function fifth() {
  type SecureStore = string;
  const label: SecureStore = "key";
  return SecureStore.setItemAsync(label, "value");
}`,
    reports: 4,
  },
  "overrides.ts": {
    source: `import * as SecureStore from "expo-secure-store";
export const a = (options: object) =>
  SecureStore.setItemAsync("key", "value", {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    ...options,
  });
export const b = () =>
  SecureStore.setItemAsync("key", "value", {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    keychainAccessible: SecureStore.WHEN_UNLOCKED,
  });
export const c = () =>
  SecureStore.setItemAsync("key", "value", {
    ["keychainAccessible"]: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
export const d = (rest: [string, string, object]) =>
  SecureStore.setItemAsync(...rest, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });`,
    reports: 4,
  },
  "device-only.ts": {
    source: `import * as SecureStore from "expo-secure-store";
import { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, getItem } from "expo-secure-store";
const deviceOnly = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const foreground = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY } as const;
export const a = () => SecureStore.getItemAsync("key", deviceOnly);
export const b = () => SecureStore.setItemAsync("key", "value", deviceOnly);
export const c = () => SecureStore.deleteItemAsync("key", foreground);
export const d = () => getItem("key", { keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
export type Options = SecureStore.SecureStoreOptions;
export const available = () => SecureStore.isAvailableAsync();`,
    reports: 0,
  },
  "other-stores.ts": {
    source: `import AsyncStorage from "@react-native-async-storage/async-storage";
export const a = () => AsyncStorage.getItem("key");
export const b = (store: { setItemAsync(key: string, value: string): void }) =>
  store.setItemAsync("key", "value");
export function c() {
  const SecureStore = { setItemAsync: (_key: string, _value: string) => {} };
  return SecureStore.setItemAsync("key", "value");
}`,
    reports: 0,
  },
};

const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "noli-secure-store-rule-"));
afterAll(() => NodeFS.rmSync(directory, { recursive: true, force: true }));

function lintFixtures(): Map<string, number> {
  for (const [name, { source }] of Object.entries(FIXTURES)) {
    NodeFS.writeFileSync(NodePath.join(directory, name), `${source}\n`);
  }
  const config = NodePath.join(directory, ".oxlintrc.json");
  NodeFS.writeFileSync(
    config,
    JSON.stringify({
      jsPlugins: [
        {
          name: "noli-mobile",
          specifier: NodePath.join(ROOT, "oxlint-plugin-noli-mobile/index.ts"),
        },
      ],
      rules: { "noli-mobile/secure-store-device-only": "error" },
    }),
  );
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [oxlint, "--config", config, "--format", "json", directory],
    { cwd: ROOT, encoding: "utf8" },
  );
  const { diagnostics } = JSON.parse(result.stdout) as {
    diagnostics: ReadonlyArray<{ code: string; filename: string }>;
  };
  const counts = new Map<string, number>();
  for (const diagnostic of diagnostics) {
    if (diagnostic.code !== RULE) continue;
    const name = NodePath.basename(diagnostic.filename);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

describe("noli-mobile/secure-store-device-only", () => {
  it("is on for the app's own source in the root lint config", async () => {
    const { default: config } = (await import(
      NodeURL.pathToFileURL(NodePath.join(ROOT, "vite.config.ts")).href
    )) as {
      default: {
        lint: {
          jsPlugins: ReadonlyArray<unknown>;
          ignorePatterns?: ReadonlyArray<string>;
          overrides: ReadonlyArray<{
            files: ReadonlyArray<string>;
            excludeFiles?: ReadonlyArray<string>;
            rules?: Record<string, unknown>;
          }>;
        };
      };
    };
    expect(config.lint.jsPlugins).toContain("./oxlint-plugin-noli-mobile/index.ts");
    expect(
      config.lint.overrides.filter(
        (override) =>
          override.rules?.["noli-mobile/secure-store-device-only"] === "error" &&
          override.files.includes("apps/mobile/**"),
      ),
    ).toHaveLength(1);
    // Nothing later turns it off for part of the app, and nothing ignores the app's files.
    expect(
      config.lint.overrides.flatMap((override) => {
        const level = override.rules?.["noli-mobile/secure-store-device-only"];
        return level === undefined || level === "error" ? [] : [level];
      }),
    ).toEqual([]);
    const appFiles = [
      "apps/mobile/src/persistence/mobile-secure-storage.ts",
      "apps/mobile/modules/noli-mesh/src/index.ts",
      "apps/mobile/index.ts",
    ];
    expect(
      (config.lint.ignorePatterns ?? []).filter((pattern) =>
        appFiles.some((file) => NodePath.matchesGlob(file, pattern)),
      ),
    ).toEqual([]);
  });

  it("reports every read, write and delete without a class that stays on this device", () => {
    const counts = lintFixtures();
    for (const [name, { reports }] of Object.entries(FIXTURES)) {
      expect({ name, reports: counts.get(name) ?? 0 }).toEqual({ name, reports });
    }
  });
});
