/** @jest-environment node */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

import { assessBundle, DEVELOPMENT_ONLY_MARKERS, main } from "../scripts/lib/bundle-exclusions";

/* eslint-disable @typescript-eslint/no-require-imports */
const { resolverFor, PRODUCTION_REPLACEMENTS } = require("../scripts/lib/metro-variant.cjs") as {
  resolverFor: (
    variant: string | undefined,
  ) => (
    context: unknown,
    moduleName: string,
    platform: string | null,
  ) => { type: string; filePath?: string };
  PRODUCTION_REPLACEMENTS: ReadonlyMap<string, string>;
};
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.join(__dirname, "..");
const ROUTES = path.join(ROOT, "src/features/conversation/stress/routes.ts");
const CHANGES_ROUTES = path.join(ROOT, "src/features/changes/stress/routes.ts");
const INBOX_ROUTES = path.join(ROOT, "src/features/inbox/stress/routes.ts");

/** A Metro context whose default resolution maps a request to `files[request]`. */
function context(files: Record<string, string>) {
  return {
    resolveRequest: (_: unknown, moduleName: string) =>
      files[moduleName] ? { type: "sourceFile", filePath: files[moduleName] } : { type: "empty" },
  };
}

describe("production bundles exclude development-only modules", () => {
  it("names stand-ins that exist for modules that exist", () => {
    expect([...PRODUCTION_REPLACEMENTS.keys()]).toEqual([ROUTES, INBOX_ROUTES, CHANGES_ROUTES]);
    for (const [from, to] of PRODUCTION_REPLACEMENTS) {
      expect(existsSync(from)).toBe(true);
      expect(existsSync(to)).toBe(true);
      // A stand-in brings none of its stress screen's imports.
      expect(readFileSync(to, "utf8")).not.toMatch(/import (?!type)/);
    }
  });

  it("swaps the stress routes only in production", () => {
    const files = { "./stress/routes": ROUTES, "./other": path.join(ROOT, "src/other.ts") };
    const production = resolverFor("production");
    expect(production(context(files), "./stress/routes", "android")).toEqual({
      type: "sourceFile",
      filePath: PRODUCTION_REPLACEMENTS.get(ROUTES),
    });
    expect(production(context(files), "./other", "ios")).toEqual({
      type: "sourceFile",
      filePath: files["./other"],
    });
    for (const variant of ["development", "preview", undefined])
      expect(resolverFor(variant)(context(files), "./stress/routes", "android")).toEqual({
        type: "sourceFile",
        filePath: ROUTES,
      });
  });

  it("keeps jsonc-parser on its ES module build", () => {
    const seen: string[] = [];
    resolverFor("production")(
      {
        resolveRequest: (_: unknown, name: string) => {
          seen.push(name);
          return { type: "empty" };
        },
      },
      "jsonc-parser",
      "ios",
    );
    expect(seen).toEqual(["jsonc-parser/lib/esm/main.js"]);
  });

  it("the markers are string literals of the modules they stand for", () => {
    for (const { marker, module } of DEVELOPMENT_ONLY_MARKERS)
      expect(readFileSync(path.join(ROOT, module), "utf8")).toContain(marker.trim());
  });

  it("fails a production bundle holding a marker and a preview bundle lacking one", () => {
    const all = Buffer.from(DEVELOPMENT_ONLY_MARKERS.map(({ marker }) => marker).join("\0"));
    expect(assessBundle("production", Buffer.from("app code"))).toEqual([]);
    expect(assessBundle("production", all)).toHaveLength(DEVELOPMENT_ONLY_MARKERS.length);
    expect(assessBundle("preview", all)).toEqual([]);
    expect(assessBundle("preview", Buffer.from("app code"))).toHaveLength(
      DEVELOPMENT_ONLY_MARKERS.length,
    );
  });
});

/** A one-entry deflated zip, as an APK holds its bundle. */
function apk(dir: string, name: string, entry: string, data: Buffer): string {
  const deflated = deflateRawSync(data);
  const crc = crc32(data);
  const nameBytes = Buffer.from(entry);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(deflated.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(deflated.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  const directoryOffset = local.length + nameBytes.length + deflated.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBytes.length, 12);
  end.writeUInt32LE(directoryOffset, 16);
  const file = path.join(dir, name);
  writeFileSync(file, Buffer.concat([local, nameBytes, deflated, central, nameBytes, end]));
  return file;
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

describe("check-bundle-exclusions", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bundle-exclusions-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const markers = Buffer.from(DEVELOPMENT_ONLY_MARKERS.map(({ marker }) => marker).join("\0"));
  const BUNDLE = "assets/index.android.bundle";

  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it("passes clean production beside a preview control, and fails a leak", () => {
    const preview = apk(dir, "noli-preview-a.apk", BUNDLE, markers);
    const clean = apk(dir, "noli-production-a.apk", BUNDLE, Buffer.from("app"));
    const leaky = apk(dir, "noli-production-b.apk", BUNDLE, markers);
    expect(main([preview, clean])).toBe(0);
    expect(main([preview, leaky])).toBe(1);
  });

  it("refuses a production check without a positive control", () => {
    const clean = apk(dir, "noli-production-c.apk", BUNDLE, Buffer.from("app"));
    expect(main([clean])).toBe(1);
  });

  it("skips a debug build without a bundle, but not a production one", () => {
    const preview = apk(dir, "noli-preview-b.apk", BUNDLE, markers);
    const debug = apk(dir, "noli-development-debug.apk", "classes.dex", Buffer.from("dex"));
    const empty = apk(dir, "noli-production-d.apk", "classes.dex", Buffer.from("dex"));
    expect(main([preview, debug])).toBe(0);
    expect(main([preview, empty])).toBe(1);
  });
});
