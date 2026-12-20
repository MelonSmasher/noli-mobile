import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { diffTrees, hashTree, main, type Platform } from "./check-prebuild-reproducible.mts";

let root: string;
beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prebuild-reproducible-"));
});
afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }));

/** A prebuild that writes the given files into `<root>/<platform>`, a fresh tree each time. */
const writer = (...runs: ReadonlyArray<Record<string, string>>) => {
  let run = 0;
  return (platform: Platform) => {
    const directory = NodePath.join(root, platform);
    NodeFS.rmSync(directory, { recursive: true, force: true });
    for (const [file, text] of Object.entries(runs[run++] ?? {})) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(directory, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(directory, file), text);
    }
  };
};

it("hashes paths, types and bytes, and names what differs", () => {
  writer({ "a/b.txt": "one", "c.txt": "two" })("ios");
  const first = hashTree(NodePath.join(root, "ios"));
  expect([...first.files.keys()]).toEqual(["a/", "a/b.txt", "c.txt"]);
  writer({ "a/b.txt": "one", "c.txt": "changed", "d.txt": "new" })("ios");
  const second = hashTree(NodePath.join(root, "ios"));
  expect(second.hash).not.toBe(first.hash);
  expect(diffTrees(first.files, second.files).sort()).toEqual(["c.txt", "d.txt"]);
});

it("passes two identical prebuilds and fails two that differ", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const same = { "app/project.pbxproj": "A1B2" };
    expect(main(["ios"], writer(same, same), root)).toBe(0);
    expect(main(["ios"], writer(same, { "app/project.pbxproj": "C3D4" }), root)).toBe(1);
    expect(error).toHaveBeenCalledWith("  app/project.pbxproj");
    expect(main(["windows"], writer(), root)).toBe(2);
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
});
