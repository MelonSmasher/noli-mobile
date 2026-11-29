/** @jest-environment node */
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import type { LicenceManifest } from "../../src/licences/manifest";
import { PROJECT_ROOT } from "./process";
import {
  BUNDLED_ARTIFACTS,
  type BundledArtifact,
  checkManifest,
  declaredLicence,
  generateManifest,
  isLicenceAllowed,
  LicencePolicyError,
  main,
  MANIFEST_FILE,
  normaliseText,
  parseModuleInventory,
  readFontVersion,
  resolvePackageDir,
  serializeManifest,
  writeManifest,
} from "./third-party-licences";

const ALLOW: Readonly<Record<string, true>> = { MIT: true, "Apache-2.0": true, "OFL-1.1": true };
const NONE = {
  artifacts: [],
  allowlist: ALLOW,
  exceptions: {},
  overrides: {},
  goModuleLicences: null,
} as const;

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "licences-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

interface FixturePackage {
  readonly version?: string;
  readonly license?: unknown;
  readonly licenses?: unknown;
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<string, { optional: boolean }>;
  readonly os?: string[];
  /** Licence file name -> contents; defaults to an MIT LICENSE naming the package. */
  readonly files?: Record<string, string>;
}

/** Writes a package at `relDir` (e.g. "node_modules/a/node_modules/b"). */
function pkg(relDir: string, spec: FixturePackage = {}): void {
  const dir = path.join(root, relDir);
  mkdirSync(dir, { recursive: true });
  const name = relDir.split("node_modules/").pop()!.replace(/\/$/, "");
  const { files, ...json } = spec;
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name, version: "1.0.0", license: "MIT", ...json }),
  );
  for (const [file, text] of Object.entries(files ?? { LICENSE: `MIT licence for ${name}\n` })) {
    writeFileSync(path.join(dir, file), text);
  }
}

function rootPackage(
  dependencies: Record<string, string>,
  devDependencies: Record<string, string> = {},
): void {
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", version: "0.0.0", dependencies, devDependencies }),
  );
}

function ids(manifest: LicenceManifest): string[] {
  return manifest.entries.map((e) => `${e.name}@${e.version}`);
}

function problemsOf(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof LicencePolicyError) return error.problems;
    throw error;
  }
  throw new Error("expected a LicencePolicyError");
}

describe("production closure", () => {
  it("follows dependencies but never devDependencies or their subtrees", () => {
    rootPackage({ a: "1.0.0" }, { "dev-tool": "1.0.0" });
    pkg("node_modules/a", { dependencies: { b: "1.0.0" } });
    pkg("node_modules/b");
    pkg("node_modules/dev-tool", { dependencies: { "dev-helper": "1.0.0" } });
    pkg("node_modules/dev-helper");

    expect(ids(generateManifest({ root, ...NONE }))).toEqual(["a@1.0.0", "b@1.0.0"]);
  });

  it("resolves the nearest nested copy before hoisted ones, as Node does", () => {
    rootPackage({ a: "1.0.0", b: "1.0.0", c: "1.0.0" });
    pkg("node_modules/a", { dependencies: { b: "2.0.0" } });
    pkg("node_modules/a/node_modules/b", { version: "2.0.0" });
    pkg("node_modules/a/node_modules/inner", { dependencies: { b: "2.0.0" } });
    pkg("node_modules/b");
    pkg("node_modules/c", { dependencies: { b: "1.0.0" } });

    expect(resolvePackageDir(root, path.join(root, "node_modules/a"), "b")).toBe(
      path.join(root, "node_modules/a/node_modules/b"),
    );
    expect(resolvePackageDir(root, path.join(root, "node_modules/a/node_modules/inner"), "b")).toBe(
      path.join(root, "node_modules/a/node_modules/b"),
    );
    expect(resolvePackageDir(root, path.join(root, "node_modules/c"), "b")).toBe(
      path.join(root, "node_modules/b"),
    );
    expect(ids(generateManifest({ root, ...NONE }))).toEqual([
      "a@1.0.0",
      "b@1.0.0",
      "b@2.0.0",
      "c@1.0.0",
    ]);
  });

  it("dedupes identical name@version installed in two places", () => {
    rootPackage({ a: "1.0.0", b: "1.0.0" });
    pkg("node_modules/a", { dependencies: { c: "1.0.0" } });
    pkg("node_modules/a/node_modules/c");
    pkg("node_modules/b", { dependencies: { c: "1.0.0" } });
    pkg("node_modules/b/node_modules/c");

    expect(ids(generateManifest({ root, ...NONE }))).toEqual(["a@1.0.0", "b@1.0.0", "c@1.0.0"]);
  });

  it("includes installed optional and non-optional peer dependencies only", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", {
      optionalDependencies: { "opt-installed": "1.0.0", "opt-missing": "1.0.0", "opt-native": "1" },
      peerDependencies: { peer: "1.0.0", "peer-optional": "1.0.0", "peer-missing": "1.0.0" },
      peerDependenciesMeta: { "peer-optional": { optional: true } },
    });
    pkg("node_modules/opt-installed");
    pkg("node_modules/opt-native", { os: ["darwin"] });
    pkg("node_modules/peer");
    pkg("node_modules/peer-optional");

    expect(ids(generateManifest({ root, ...NONE }))).toEqual([
      "a@1.0.0",
      "opt-installed@1.0.0",
      "peer@1.0.0",
    ]);
  });

  it("fails when a required dependency is not installed", () => {
    rootPackage({ a: "1.0.0", gone: "1.0.0" });
    pkg("node_modules/a", { dependencies: { "also-gone": "1.0.0" } });

    expect(problemsOf(() => generateManifest({ root, ...NONE }))).toEqual([
      "gone (required by package.json) is not installed",
      "also-gone (required by a@1.0.0) is not installed",
    ]);
  });
});

describe("licence expressions", () => {
  it.each([
    ["MIT", true],
    ["GPL-3.0-only", false],
    ["MIT OR GPL-3.0-only", true],
    ["(GPL-3.0-only OR MIT)", true],
    ["MIT AND Apache-2.0", true],
    ["MIT AND GPL-3.0-only", false],
    ["GPL-3.0-only AND MIT OR Apache-2.0", true],
    ["MIT AND (GPL-3.0-only OR Apache-2.0)", true],
    ["(MIT OR GPL-3.0-only) AND LGPL-2.1-only", false],
    ["Apache-2.0 WITH LLVM-exception", false],
    ["MIT OR", false],
    ["(MIT", false],
    ["SEE LICENSE IN LICENSE.txt", false],
    ["", false],
  ])("%j allowed: %s", (expression, allowed) => {
    expect(isLicenceAllowed(expression, ALLOW)).toBe(allowed);
  });

  it("accepts a WITH exception only when that combination is allowlisted", () => {
    expect(
      isLicenceAllowed("Apache-2.0 WITH LLVM-exception", {
        "Apache-2.0 WITH LLVM-exception": true,
      }),
    ).toBe(true);
  });

  it("reads the legacy licenses field", () => {
    expect(declaredLicence({ licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] })).toBe(
      "MIT OR Apache-2.0",
    );
    expect(declaredLicence({ licenses: { type: "ISC" } })).toBe("ISC");
    expect(declaredLicence({ license: { type: "BSD-2-Clause" } })).toBe("BSD-2-Clause");
    expect(declaredLicence({ licenses: [{ url: "x" }] })).toBeNull();
    expect(declaredLicence({})).toBeNull();
  });
});

describe("policy failures", () => {
  it("fails on an injected dependency with an unlisted licence (negative control)", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", { dependencies: { injected: "1.0.0" } });
    pkg("node_modules/injected", { license: "GPL-3.0-only" });

    expect(problemsOf(() => generateManifest({ root, ...NONE }))).toEqual([
      'injected@1.0.0: licence "GPL-3.0-only" is not on the allowlist',
    ]);
    // The committed allowlist rejects it too.
    expect(problemsOf(() => generateManifest({ root, artifacts: [] }))).toContain(
      'injected@1.0.0: licence "GPL-3.0-only" is not on the allowlist',
    );
  });

  it("accepts an unlisted licence only through an exception for that exact package", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", { license: "MPL-2.0" });
    const exceptions = { "a@1.0.0": { license: "MPL-2.0", reason: "reviewed" } };

    expect(ids(generateManifest({ root, ...NONE, exceptions }))).toEqual(["a@1.0.0"]);
    expect(
      problemsOf(() =>
        generateManifest({
          root,
          ...NONE,
          exceptions: { ...exceptions, "b@1.0.0": { license: "MPL-2.0", reason: "stale" } },
        }),
      ),
    ).toEqual(["licence exception b@1.0.0 matches no package in the closure"]);
  });

  it("fails on a missing licence declaration", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", { license: undefined });

    expect(problemsOf(() => generateManifest({ root, ...NONE }))).toEqual([
      `a@1.0.0: no license declared (${path.join("node_modules", "a")}/package.json)`,
    ]);
  });

  it("fails when a package ships no licence text, unless an override covers it", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", { files: { "README.md": "# a\n" } });

    expect(problemsOf(() => generateManifest({ root, ...NONE }))).toEqual([
      `a@1.0.0: no licence text file in ${path.join("node_modules", "a")}`,
    ]);

    const manifest = generateManifest({
      root,
      ...NONE,
      overrides: { "a@1.0.0": { reason: "upstream LICENSE", text: "Upstream MIT text" } },
    });
    expect(Object.values(manifest.texts)).toEqual(["Upstream MIT text\n"]);

    const fromFile = generateManifest({
      root,
      ...NONE,
      overrides: { "a@1.0.0": { reason: "README carries it", textFile: "README.md" } },
    });
    expect(Object.values(fromFile.texts)).toEqual(["# a\n"]);
  });

  it("rejects overrides that are stale or unnecessary", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a");

    expect(
      problemsOf(() =>
        generateManifest({
          root,
          ...NONE,
          overrides: {
            "a@1.0.0": { reason: "r", text: "t" },
            "gone@1.0.0": { reason: "r", text: "t" },
          },
        }),
      ),
    ).toEqual([
      "a@1.0.0: ships LICENSE; remove its text override",
      "text override gone@1.0.0 matches no package in the closure",
    ]);
  });
});

describe("licence texts", () => {
  it("finds licence files case-insensitively and shares identical texts", () => {
    rootPackage({ a: "1.0.0", b: "1.0.0", c: "1.0.0", d: "1.0.0" });
    pkg("node_modules/a", { files: { "licence.md": "Shared\r\n" } });
    pkg("node_modules/b", { files: { COPYING: "Shared\n\n" } });
    pkg("node_modules/c", {
      files: { "LICENSE-MIT": "MIT part\n", "LICENSE-APACHE": "Apache part\n" },
    });
    pkg("node_modules/d", { files: { UNLICENSE: "Public domain\n", "license.js": "code" } });

    const manifest = generateManifest({ root, ...NONE });
    const text = (name: string): string =>
      manifest.texts[manifest.entries.find((e) => e.name === name)!.textId]!;
    expect(text("a")).toBe("Shared\n");
    expect(manifest.entries[0]!.textId).toBe(manifest.entries[1]!.textId);
    expect(text("c")).toBe("Apache part\n\nMIT part\n");
    expect(text("d")).toBe("Public domain\n");
    expect(Object.keys(manifest.texts)).toHaveLength(3);
    for (const [id, body] of Object.entries(manifest.texts)) {
      expect(id).toBe(createHash("sha256").update(body).digest("hex"));
    }
  });

  it("appends NOTICE and THIRD_PARTY_NOTICES files after the licence text", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", {
      files: {
        LICENSE: "MIT\n",
        THIRD_PARTY_NOTICES: "Bundled theme notice\n",
        NOTICE: "Apache notice\n",
        "notice.js": "code",
      },
    });

    const manifest = generateManifest({ root, ...NONE });
    expect(manifest.texts[manifest.entries[0]!.textId]).toBe(
      "MIT\n\nApache notice\n\nBundled theme notice\n",
    );
  });

  it("does not accept a notice in place of a licence", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", { files: { NOTICE: "Only a notice\n" } });

    expect(problemsOf(() => generateManifest({ root, ...NONE }))).toEqual([
      `a@1.0.0: no licence text file in ${path.join("node_modules", "a")}`,
    ]);
  });
});

/** A minimal sfnt with one `name` table holding nameID 5 as Windows UTF-16BE. */
function fontWithVersion(version: string): Buffer {
  const text = Buffer.from(version, "utf16le").swap16();
  const name = Buffer.alloc(6 + 12 + text.length);
  name.writeUInt16BE(0, 0);
  name.writeUInt16BE(1, 2);
  name.writeUInt16BE(18, 4);
  [3, 1, 0x409, 5, text.length, 0].forEach((v, i) => name.writeUInt16BE(v, 6 + i * 2));
  text.copy(name, 18);
  const header = Buffer.alloc(12 + 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(1, 4);
  header.write("name", 12, "latin1");
  header.writeUInt32BE(header.length, 20);
  header.writeUInt32BE(name.length, 24);
  return Buffer.concat([header, name]);
}

describe("bundled artifacts", () => {
  const font: BundledArtifact = {
    kind: "asset",
    name: "Test Font",
    version: { fontFile: "assets/test.ttf" },
    license: "OFL-1.1",
    source: "https://example.invalid/font",
    textFile: "assets/OFL.txt",
  };

  beforeEach(() => {
    rootPackage({});
    mkdirSync(path.join(root, "assets"));
    writeFileSync(path.join(root, "assets/OFL.txt"), "SIL Open Font License\n");
  });

  it("takes the version from the font name table", () => {
    writeFileSync(
      path.join(root, "assets/test.ttf"),
      fontWithVersion("Version 2.304; ttfautohint (v1.8.4.7-5d5b);Nerd Fonts 3.4.0"),
    );
    expect(readFontVersion(path.join(root, "assets/test.ttf"))).toBe(
      "Version 2.304; ttfautohint (v1.8.4.7-5d5b);Nerd Fonts 3.4.0",
    );
    expect(generateManifest({ root, ...NONE, artifacts: [font] }).entries).toEqual([
      {
        kind: "asset",
        name: "Test Font",
        version: "2.304 (Nerd Fonts 3.4.0)",
        license: "OFL-1.1",
        source: "https://example.invalid/font",
        textId: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
  });

  it("fails on an unreadable font, a missing text file or an unlisted licence", () => {
    writeFileSync(path.join(root, "assets/test.ttf"), Buffer.alloc(8));
    expect(
      problemsOf(() =>
        generateManifest({
          root,
          ...NONE,
          artifacts: [
            font,
            { ...font, name: "No Text", version: "1", textFile: "assets/missing.txt" },
            { ...font, name: "GPL Blob", kind: "native", version: "1", license: "GPL-2.0-only" },
          ],
        }),
      ),
    ).toEqual([
      "asset Test Font: assets/test.ttf: not a font file",
      "asset No Text: licence text assets/missing.txt does not exist",
      'native GPL Blob: licence "GPL-2.0-only" is not on the allowlist',
    ]);
  });
});

interface FixtureModule {
  readonly module: string;
  readonly version: string;
  /** Notice path (relative to the module's notice directory) -> contents. */
  readonly files: Readonly<Record<string, string>>;
}

const FETCH_HINT = "run bun scripts/mesh-core.ts fetch ios android";
const ANDROID_MISSING = `Mesh Core android package modules/noli-runtime/vendor/mesh-core/android: not fetched; ${FETCH_HINT}`;

function meshLock(version = "0.2.0"): void {
  const dir = path.join(root, "modules/noli-runtime");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "mesh-core.lock.json"),
    JSON.stringify({ registry: "https://example.invalid/noli-mesh", version }),
  );
}

/** The Rust client facade's verified release: licenses.json behind the vendor symlink. */
function clientMobile(manifest: unknown): void {
  const vendor = path.join(root, "modules/noli-runtime/vendor");
  const dir = path.join(vendor, ".client-mobile.versions", "cd".repeat(32));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "licenses.json"), JSON.stringify(manifest));
  rmSync(path.join(vendor, "client-mobile"), { force: true });
  symlinkSync(path.relative(vendor, dir), path.join(vendor, "client-mobile"));
}

const NO_CRATES = { schemaVersion: 1, entries: [], texts: {} };

/** A fetched package as the reference consumer lays it out: a symlink to `.<platform>.versions/<digest>/`. */
function meshPackage(
  platform: "ios" | "android",
  modules: readonly FixtureModule[],
  { version = "0.2.0", goVersion = "go1.27.2" } = {},
): string {
  const vendor = path.join(root, "modules/noli-runtime/vendor/mesh-core");
  const dir = path.join(vendor, `.${platform}.versions`, "ab".repeat(32));
  mkdirSync(path.join(dir, "notices"), { recursive: true });
  writeFileSync(path.join(dir, "LICENSE"), "MIT License\n\nCopyright Mesh Core\n");
  writeFileSync(path.join(dir, "notices/GO-LICENSE"), "Copyright The Go Authors (BSD)\n");
  writeFileSync(
    path.join(dir, "sbom.spdx.json"),
    JSON.stringify({
      packages: [
        { SPDXID: "SPDXRef-noli-mesh", name: "noli-mesh", versionInfo: version },
        { SPDXID: "SPDXRef-Go-Toolchain", name: "Go toolchain", versionInfo: goVersion },
      ],
    }),
  );
  const rows = modules.map(
    (m) => `${m.module}\t${m.version}\t${Object.keys(m.files).length} notice file(s)\n`,
  );
  writeFileSync(
    path.join(dir, "notices/MODULES.txt"),
    `Noli Mesh Core mobile library: linked Go module dependency inventory\n\n${rows.join("")}`,
  );
  for (const m of modules) {
    const noticeDir = path.join(dir, "notices", `${m.module.split("/").join("__")}@${m.version}`);
    for (const [file, text] of Object.entries(m.files)) {
      mkdirSync(path.dirname(path.join(noticeDir, file)), { recursive: true });
      writeFileSync(path.join(noticeDir, file), text);
    }
  }
  symlinkSync(path.relative(vendor, dir), path.join(vendor, platform));
  return dir;
}

describe("Mesh Core notices", () => {
  const shared: FixtureModule = {
    module: "example.com/multi",
    version: "v1.0.0",
    // Written out of order: the text must follow the sorted paths.
    files: {
      "sub/LICENSE.txt": "MIT for a subpackage\n",
      LICENSE: "BSD-3-Clause for the module\n",
      AUTHORS: "Example Authors\n",
    },
  };
  const iosOnly: FixtureModule = {
    module: "example.com/ios-only",
    version: "v0.0.0-20250124233751-d4cd19a26976",
    files: { LICENSE: "MIT for ios-only\n" },
  };
  const androidOnly: FixtureModule = {
    module: "example.com/android-only",
    version: "v0.5.0",
    files: { "LICENSE.md": "Apache for android-only\n" },
  };
  const LICENCES: Readonly<Record<string, string>> = {
    "example.com/multi@v1.0.0": "BSD-3-Clause AND MIT",
    "example.com/ios-only@v0.0.0-20250124233751-d4cd19a26976": "MIT",
    "example.com/android-only@v0.5.0": "Apache-2.0",
  };
  const options = (goModuleLicences: Readonly<Record<string, string>> = LICENCES) => ({
    root,
    ...NONE,
    allowlist: { ...ALLOW, "BSD-3-Clause": true as const },
    goModuleLicences,
    nativeExceptions: {},
  });

  beforeEach(() => {
    rootPackage({});
    meshLock();
    clientMobile(NO_CRATES);
  });

  it("parses inventory rows after the prose header and rejects a malformed row", () => {
    expect(
      parseModuleInventory(
        "Inventory\n\na.com/x\tv1.2.0\t1 notice file(s)\nb.com/y\tv0.1.0\t3 notice file(s)\n",
      ),
    ).toEqual([
      { module: "a.com/x", version: "v1.2.0", files: 1 },
      { module: "b.com/y", version: "v0.1.0", files: 3 },
    ]);
    expect(() => parseModuleInventory("Inventory\n\na.com/x\tv1.2.0\tsome notices\n")).toThrow(
      "notices/MODULES.txt line 3 is not a module row",
    );
  });

  it("lists Mesh Core, each Go runtime and the union of both platforms' modules", () => {
    meshPackage("ios", [shared, iosOnly]);
    meshPackage("android", [shared, androidOnly], { goVersion: "go1.27.1" });

    const manifest = generateManifest(options());
    expect(
      manifest.entries.map((e) => [e.kind, `${e.name}@${e.version}`, e.license, e.source]),
    ).toEqual([
      [
        "native",
        "example.com/android-only@v0.5.0",
        "Apache-2.0",
        "https://pkg.go.dev/example.com/android-only@v0.5.0",
      ],
      [
        "native",
        "example.com/ios-only@v0.0.0-20250124233751-d4cd19a26976",
        "MIT",
        "https://pkg.go.dev/example.com/ios-only@v0.0.0-20250124233751-d4cd19a26976",
      ],
      [
        "native",
        "example.com/multi@v1.0.0",
        "BSD-3-Clause AND MIT",
        "https://pkg.go.dev/example.com/multi@v1.0.0",
      ],
      ["native", "go@go1.27.1", "BSD-3-Clause", "https://go.dev/"],
      ["native", "go@go1.27.2", "BSD-3-Clause", "https://go.dev/"],
      ["native", "noli-mesh-core@0.2.0", "MIT", "https://github.com/MelonSmasher/noli-mesh-core"],
    ]);
    const textOf = (name: string) =>
      manifest.texts[manifest.entries.find((e) => e.name === name)!.textId];
    expect(textOf("example.com/multi")).toBe(
      "Example Authors\n\nBSD-3-Clause for the module\n\nMIT for a subpackage\n",
    );
    expect(textOf("noli-mesh-core")).toBe(normaliseText("MIT License\n\nCopyright Mesh Core\n"));
    expect(textOf("go")).toBe("Copyright The Go Authors (BSD)\n");
  });

  it("fails on an inventory module without a reviewed id and on a table entry matching no module", () => {
    meshPackage("ios", [shared, iosOnly]);
    meshPackage("android", [shared, androidOnly]);
    const { "example.com/android-only@v0.5.0": _, ...withoutAndroidOnly } = LICENCES;

    expect(
      problemsOf(() =>
        generateManifest(
          options({
            ...withoutAndroidOnly,
            // The same module at another version is stale, not a match.
            "example.com/multi@v0.9.0": "MIT",
          }),
        ),
      ),
    ).toEqual([
      "Go module example.com/android-only@v0.5.0: no reviewed SPDX id in GO_MODULE_LICENCES",
      "Go module licence example.com/multi@v0.9.0 matches no module in the Mesh Core packages",
    ]);
  });

  it("fails on a reviewed id that is not on the allowlist", () => {
    meshPackage("ios", [shared, iosOnly]);
    meshPackage("android", [shared, androidOnly]);

    expect(
      problemsOf(() =>
        generateManifest(
          options({ ...LICENCES, "example.com/multi@v1.0.0": "MIT AND GPL-2.0-only" }),
        ),
      ),
    ).toEqual([
      'native example.com/multi@v1.0.0: licence "MIT AND GPL-2.0-only" is not on the allowlist',
    ]);
  });

  it("fails with the fetch command when a package is missing, without calling the other platform's modules stale", () => {
    meshPackage("ios", [shared, iosOnly]);

    expect(problemsOf(() => generateManifest(options()))).toEqual([ANDROID_MISSING]);
  });

  it("makes generate and check exit 1 naming the fetch command when a package is missing", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    meshPackage("ios", [shared, iosOnly]);
    try {
      expect(main(["generate"], options())).toBe(1);
      expect(main(["check"], options())).toBe(1);
      expect(error.mock.calls).toEqual([
        [expect.stringContaining(ANDROID_MISSING)],
        [expect.stringContaining(ANDROID_MISSING)],
      ]);
    } finally {
      error.mockRestore();
    }
  });

  it("rejects a package that is stale, disagrees with its inventory or with the other platform", () => {
    meshPackage("ios", [shared, iosOnly], { version: "0.1.0" });
    const android = meshPackage("android", [shared, androidOnly]);
    rmSync(path.join(android, "notices/example.com__multi@v1.0.0/AUTHORS"));

    expect(problemsOf(() => generateManifest(options()))).toEqual([
      `Mesh Core ios package modules/noli-runtime/vendor/mesh-core/ios is 0.1.0 but the lock pins 0.2.0; ${FETCH_HINT}`,
      "Mesh Core android package modules/noli-runtime/vendor/mesh-core/android: " +
        `notices/example.com__multi@v1.0.0 holds 2 notice file(s), MODULES.txt lists 3; ${FETCH_HINT}`,
    ]);

    rmSync(path.join(root, "modules"), { recursive: true });
    meshLock();
    clientMobile(NO_CRATES);
    meshPackage("ios", [shared, iosOnly]);
    meshPackage("android", [
      { ...shared, files: { ...shared.files, LICENSE: "Changed\n" } },
      androidOnly,
    ]);
    expect(problemsOf(() => generateManifest(options()))).toEqual([
      "native example.com/multi@v1.0.0: notices differ between the ios and android packages",
    ]);
  });
});

describe("manifest file", () => {
  beforeEach(() => {
    rootPackage({ zeta: "1.0.0", alpha: "1.0.0" });
    pkg("node_modules/zeta");
    pkg("node_modules/alpha");
  });

  it("is deterministic, sorted and free of absolute paths", () => {
    const first = serializeManifest(generateManifest({ root, ...NONE }));
    const second = serializeManifest(generateManifest({ root, ...NONE }));
    expect(first).toBe(second);
    expect(first.endsWith("}\n")).toBe(true);
    expect(first).not.toContain(root);
    expect(ids(JSON.parse(first) as LicenceManifest)).toEqual(["alpha@1.0.0", "zeta@1.0.0"]);
  });

  it("check passes on a fresh file and reports a stale one", () => {
    writeManifest({ root, ...NONE });
    expect(checkManifest({ root, ...NONE })).toEqual({ ok: true, messages: [] });

    const file = path.join(root, MANIFEST_FILE);
    const edited = JSON.parse(readFileSync(file, "utf8")) as LicenceManifest;
    writeFileSync(
      file,
      serializeManifest({
        ...edited,
        entries: edited.entries.map((e) => (e.name === "alpha" ? { ...e, license: "ISC" } : e)),
      }),
    );
    expect(checkManifest({ root, ...NONE })).toEqual({
      ok: false,
      messages: ["changed entry npm alpha@1.0.0"],
    });

    writeManifest({ root, ...NONE });
    rootPackage({ zeta: "1.0.0", alpha: "1.0.0", added: "1.0.0" });
    pkg("node_modules/added", { files: { LICENSE: "New text\n" } });
    const stale = checkManifest({ root, ...NONE });
    expect(stale.ok).toBe(false);
    expect(stale.messages).toEqual([
      "missing entry npm added@1.0.0",
      expect.stringMatching(/^text [0-9a-f]{64} missing or changed$/),
    ]);
  });

  it("check fails when the manifest is missing", () => {
    expect(checkManifest({ root, ...NONE })).toEqual({
      ok: false,
      messages: [`${MANIFEST_FILE} does not exist`],
    });
  });
});

describe("main", () => {
  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("generate writes the file; check exits 0 when fresh and 1 after an entry is edited", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a");
    const options = { root, ...NONE };

    expect(main(["generate"], options)).toBe(0);
    expect(main(["check"], options)).toBe(0);

    const file = path.join(root, MANIFEST_FILE);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace('"version": "1.0.0"', '"version": "9.9.9"'),
    );
    expect(main(["check"], options)).toBe(1);
    expect(console.error).toHaveBeenCalledWith("  - missing entry npm a@1.0.0");
    expect(console.error).toHaveBeenCalledWith("  - unexpected entry npm a@9.9.9");
  });

  it("exits 1 on a policy failure or bad arguments", () => {
    rootPackage({ a: "1.0.0" });
    pkg("node_modules/a", { license: "GPL-3.0-only" });

    expect(main(["generate"], { root, ...NONE })).toBe(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"GPL-3.0-only"'));
    expect(main(["bogus"], { root, ...NONE })).toBe(1);
    expect(main([], { root, ...NONE })).toBe(1);
    expect(main(["check", "extra"], { root, ...NONE })).toBe(1);
  });
});

describe("Rust client facade notices", () => {
  const MIT_TEXT = "MIT License\n\nCopyright the anyhow authors\n";
  const MPL_TEXT = "Mozilla Public License Version 2.0\n";
  const crates = (extra: Record<string, unknown>[] = []) => ({
    schemaVersion: 1,
    entries: [
      {
        kind: "native",
        name: "anyhow",
        version: "1.0.104",
        license: "MIT OR Apache-2.0",
        source: "https://github.com/dtolnay/anyhow",
        textId: "t-mit",
      },
      {
        kind: "native",
        name: "uniffi",
        version: "0.32.2",
        license: "MPL-2.0",
        source: "https://github.com/mozilla/uniffi-rs",
        textId: "t-mpl",
      },
      ...extra,
    ],
    texts: { "t-mit": MIT_TEXT, "t-mpl": MPL_TEXT },
  });
  const MPL = { "uniffi@0.32.2": { license: "MPL-2.0", reason: "reviewed" } };
  const options = (
    nativeExceptions: Record<string, { license: string; reason: string }> = MPL,
  ) => ({
    root,
    ...NONE,
    allowlist: { ...ALLOW, "BSD-3-Clause": true as const },
    goModuleLicences: {},
    nativeExceptions,
  });

  beforeEach(() => {
    rootPackage({});
    meshLock();
    meshPackage("ios", []);
    meshPackage("android", []);
  });

  it("lists every linked crate with its own text, re-keyed by this manifest", () => {
    clientMobile(crates());
    const manifest = generateManifest(options());
    const native = manifest.entries.filter((e) => e.name === "anyhow" || e.name === "uniffi");
    expect(native.map((e) => [e.kind, `${e.name}@${e.version}`, e.license])).toEqual([
      ["native", "anyhow@1.0.104", "MIT OR Apache-2.0"],
      ["native", "uniffi@0.32.2", "MPL-2.0"],
    ]);
    expect(manifest.texts[native[0]!.textId]).toContain("Copyright the anyhow authors");
    expect(native[0]!.textId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("accepts a non-allowlisted crate only through a reviewed exception, and fails a stale one", () => {
    clientMobile(crates());
    expect(() => generateManifest(options({}))).toThrow(
      /native uniffi@0.32.2: licence "MPL-2.0" is not on the allowlist/,
    );
    clientMobile({ ...crates(), entries: crates().entries.slice(0, 1) });
    expect(() => generateManifest(options())).toThrow(
      /native licence exception uniffi@0.32.2 matches no linked crate/,
    );
  });

  it("fails on a crate without its text and on a missing release, naming the fetch command", () => {
    clientMobile(
      crates([
        {
          kind: "native",
          name: "ghost",
          version: "1.0.0",
          license: "MIT",
          source: "x",
          textId: "nope",
        },
      ]),
    );
    expect(() => generateManifest(options())).toThrow(/malformed licence entry .*ghost/);
    rmSync(path.join(root, "modules/noli-runtime/vendor/client-mobile"));
    expect(() => generateManifest(options())).toThrow(/run bun scripts\/client-mobile.ts fetch/);
  });
});

describe("bundled native artifacts", () => {
  it("lists the JNA version the noli-runtime Android build links", () => {
    const gradle = readFileSync(
      path.join(PROJECT_ROOT, "modules/noli-runtime/android/build.gradle"),
      "utf8",
    );
    const linked = /net\.java\.dev\.jna:jna:([0-9.]+)@aar/.exec(gradle)?.[1];
    const listed = BUNDLED_ARTIFACTS.find((artifact) => artifact.name === "net.java.dev.jna:jna");
    expect(linked).toBeDefined();
    expect(listed?.version).toBe(linked);
  });

  it("lists the Media3 version the noli-radio Android build links", () => {
    const gradle = readFileSync(
      path.join(PROJECT_ROOT, "modules/noli-radio/android/build.gradle"),
      "utf8",
    );
    const linked = /def media3 = '([0-9.]+)'/.exec(gradle)?.[1];
    const listed = BUNDLED_ARTIFACTS.find((artifact) => artifact.name === "androidx.media3");
    expect(linked).toBeDefined();
    expect(listed?.version).toBe(linked);
  });

  it("lists the CameraX and ZXing versions the noli-qr-scanner Android build links, and CameraX's libyuv", () => {
    const gradle = readFileSync(
      path.join(PROJECT_ROOT, "modules/noli-qr-scanner/android/build.gradle"),
      "utf8",
    );
    const camerax = /def camerax = '([0-9.]+)'/.exec(gradle)?.[1];
    const zxing = /'com\.google\.zxing:core:([0-9.]+)'/.exec(gradle)?.[1];
    const listed = (name: string) => BUNDLED_ARTIFACTS.find((artifact) => artifact.name === name);
    expect(camerax).toBeDefined();
    expect(zxing).toBeDefined();
    expect(listed("androidx.camera")?.version).toBe(camerax);
    expect(listed("com.google.zxing:core")?.version).toBe(zxing);
    // camera-core's native image processing is libyuv, BSD-3-Clause with its own notice.
    const libyuv = listed("libyuv (in androidx.camera:camera-core)");
    expect(libyuv).toMatchObject({ version: camerax, license: "BSD-3-Clause" });
    expect(readFileSync(path.join(PROJECT_ROOT, libyuv!.textFile), "utf8")).toMatch(
      /^Copyright 2011 The LibYuv Project Authors\. All rights reserved\./,
    );
  });
});
