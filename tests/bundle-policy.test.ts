/** @jest-environment node */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

/** No UI sounds, English only with no i18n framework in v1. */
describe("bundle policy", () => {
  it("ships no sound assets", () => {
    const audio = [...files(path.join(ROOT, "assets")), ...files(path.join(ROOT, "src"))].filter(
      (file) => /\.(?:mp3|wav|caf|aiff?|ogg|m4a|aac|flac)$/i.test(file),
    );
    expect(audio).toEqual([]);
  });

  it("depends on no i18n framework", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    const i18n = Object.keys(pkg.dependencies).filter((name) =>
      /^(?:i18next|react-i18next|i18n-js|react-intl|@formatjs\/|@lingui\/|expo-localization|typesafe-i18n|rosetta)/.test(
        name,
      ),
    );
    expect(i18n).toEqual([]);
  });

  // Evergruv light/dark is the only bundled theme, like desktop.
  it("bundles Evergruv as its only theme", () => {
    const app = files(path.join(ROOT, "src")).filter(
      (file) =>
        /\.tsx?$/.test(file) && !/\.test\.tsx?$|[\\/]__(?:fixtures|render)__[\\/]/.test(file),
    );
    // Test themes (real Open VSX records) stay out of the app's import graph.
    const importsFixtures = app.filter((file) => /__fixtures__/.test(readFileSync(file, "utf8")));
    expect(importsFixtures).toEqual([]);
    const packages = [...files(path.join(ROOT, "assets")), ...files(path.join(ROOT, "src"))].filter(
      (file) => /\.vsix$/i.test(file),
    );
    expect(packages).toEqual([]);
  });

  it("lists Evergruv's MIT notice in the licence manifest", () => {
    const manifest = JSON.parse(
      readFileSync(path.join(ROOT, "third-party-licenses.json"), "utf8"),
    ) as {
      entries: { name: string; textId: string }[];
      texts: Record<string, string>;
    };
    const presentation = manifest.entries.find((e) => e.name === "@melonsmasher/noli-presentation");
    const text = manifest.texts[presentation!.textId]!;
    expect(text).toContain("themes/evergruv/ (bundled)");
    expect(text).toContain("Copyright (c) 2026 georglauterbach");
  });
});
