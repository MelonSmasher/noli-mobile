import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";

// The lint rule that keeps expo-image's cache in memory
// (oxlint-plugin-noli-mobile/rules/expo-image-memory-cache.ts), run through oxlint on fixtures.
const ROOT = NodePath.resolve(import.meta.dirname, "../../..");
const RULE = "noli-mobile(expo-image-memory-cache)";
const oxlint = NodePath.join(
  NodePath.dirname(
    NodeModule.createRequire(
      NodeModule.createRequire(import.meta.url).resolve("vite-plus/package.json"),
    ).resolve("oxlint/package.json"),
  ),
  "bin/oxlint",
);

const FIXTURES: Record<string, { readonly source: string; readonly reports: number }> = {
  "elements.tsx": {
    source: `import { Image, ImageBackground as Backdrop } from "expo-image";
const props = { cachePolicy: "memory" } as const;
export const a = <Image source="x" cachePolicy="memory" />;
export const b = <Image source="x" cachePolicy={"memory"} />;
export const c = <Image source="x" />;
export const d = <Image source="x" cachePolicy="disk" />;
export const e = <Image cachePolicy="memory" {...props} />;
export const f = <Backdrop source="x" />;
export const g = <Image {...props} cachePolicy="memory" />;
export const h = <Image source="x" cachePolicy="memory" placeholder={{ uri: "y" }} />;
export const i = <Image {...{ placeholder: { uri: "y" } }} cachePolicy="memory" />;`,
    reports: 7,
  },
  "calls.ts": {
    source: `import { Image } from "expo-image";
const options = { cachePolicy: "disk" } as const;
export const a = () => Image.prefetch("x", "memory");
export const b = () => Image.prefetch("x", { cachePolicy: "memory" });
export const c = () => Image.prefetch("x");
export const d = () => Image.prefetch("x", { cachePolicy: "memory", ...options });
export const e = () => Image.prefetch("x", { ...options, cachePolicy: "memory" });
export const f = () => Image.prefetch("x", { cachePolicy: "memory", cachePolicy: "disk" });
const policy = "cachePolicy";
export const i = () => Image.prefetch("x", { cachePolicy: "memory", [policy]: "disk" });
export const j = () => Image.prefetch("x", { cachePolicy: "memory", ["cachePolicy"]: "disk" });
export const k = () => Image.prefetch("x", { [policy]: "disk", cachePolicy: "memory" });
export const g = () => Image.loadAsync("x");
export const h = (ref: never) => Image.writeToCacheAsync(ref, "key");`,
    reports: 7,
  },
  "aliases.tsx": {
    source: `import { Image } from "expo-image";
import type { ComponentProps } from "react";
declare const Animated: { createAnimatedComponent: <T>(component: T) => T };
declare const styled: <T>(component: T) => T;
export const AnimatedImage = Animated.createAnimatedComponent(Image);
const Img = Image;
export const Styled = styled(Image);
export const all = { Image };
export { Img };
export const ok = <Image source="x" cachePolicy="memory" />;
export const clear = () => Image.clearMemoryCache();
export type Props = ComponentProps<typeof Image>;
export const named = { Image: 1 };
export const member = (other: { Image: number }) => other.Image;
export const shadowed = (Image: string) => Image.length;
export function inner() {
  const Image = "local";
  return { Image };
}
export type { Image as ImageType } from "expo-image";
const computed = () => Image["loadAsync"]("x");
const taken = Image.loadAsync;
const prefetchTaken = Image.prefetch;
export { computed, taken, prefetchTaken };`,
    reports: 7,
  },
  "shadowed.ts": {
    source: `import { Image } from "expo-image";
export const ok = () => Image.prefetch("x", "memory");
// A parameter named Image is something else: its calls aren't expo-image's.
export const shadowed = (Image: { prefetch(url: string): void; loadAsync(url: string): void }) => {
  Image.prefetch("x");
  Image.loadAsync("x");
};`,
    reports: 0,
  },
  "scopes.ts": {
    source: `import { Image } from "expo-image";
// Real expo-image calls in every kind of scope are still reported.
Image.prefetch("x");
export function inner() {
  return () => Image.loadAsync("x");
}
export class Loader {
  load = Image.loadAsync("x");
}
export const withDefault = (loaded = Image.loadAsync("x")) => loaded;`,
    reports: 4,
  },
  "loading.ts": {
    source: `import * as Everything from "expo-image";
import type { ImageSource } from "expo-image";
export const a = () => import("expo-image");
export const b = () => require("expo-image");
export type Source = ImageSource;
export const c = Everything;
import { useImage } from "expo-image";
export { Image as Picture } from "expo-image";
export * from "expo-image";
export type { ImageProps } from "expo-image";
export const d = useImage;`,
    reports: 6,
  },
};

const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "noli-expo-image-rule-"));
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
      rules: { "noli-mobile/expo-image-memory-cache": "error" },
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

describe("noli-mobile/expo-image-memory-cache", () => {
  it("reports every expo-image use that can reach its disk cache", () => {
    const counts = lintFixtures();
    for (const [name, { reports }] of Object.entries(FIXTURES)) {
      expect({ name, reports: counts.get(name) ?? 0 }).toEqual({ name, reports });
    }
  });
});
