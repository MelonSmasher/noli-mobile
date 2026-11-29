/** @jest-environment node */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { diffTrees, hashTree, main } from "./prebuild-reproducible";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "prebuild-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function writeTree(dir: string, files: Record<string, string>) {
  rmSync(dir, { recursive: true, force: true });
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), contents);
  }
}

describe("hashTree", () => {
  it("is equal for identical trees and differs on content, path or link changes", () => {
    const a = path.join(root, "a");
    const b = path.join(root, "b");
    writeTree(a, { "x/project.pbxproj": "1", Podfile: "p" });
    writeTree(b, { "x/project.pbxproj": "1", Podfile: "p" });
    expect(hashTree(a).hash).toBe(hashTree(b).hash);

    writeTree(b, { "x/project.pbxproj": "2", Podfile: "p" });
    expect(diffTrees(hashTree(a).files, hashTree(b).files)).toEqual(["x/project.pbxproj"]);

    writeTree(b, { "y/project.pbxproj": "1", Podfile: "p" });
    expect(diffTrees(hashTree(a).files, hashTree(b).files)).toEqual([
      "x/",
      "x/project.pbxproj",
      "y/",
      "y/project.pbxproj",
    ]);

    writeTree(b, { "x/project.pbxproj": "1", Podfile: "p" });
    symlinkSync("Podfile", path.join(b, "link"));
    expect(hashTree(a).hash).not.toBe(hashTree(b).hash);
  });
});

describe("main", () => {
  it("passes when both prebuilds write the same tree", () => {
    const prebuild = () => writeTree(path.join(root, "android"), { "app/build.gradle": "same" });
    expect(main(["android"], prebuild, root)).toBe(0);
  });

  it("fails when a prebuild is not deterministic", () => {
    let run = 0;
    const prebuild = () =>
      writeTree(path.join(root, "ios"), { "App.xcodeproj/project.pbxproj": `uuid ${++run}` });
    expect(main(["ios"], prebuild, root)).toBe(1);
  });

  it("rejects an unknown platform", () => {
    expect(main(["web"], () => undefined, root)).toBe(1);
  });
});
