import { describe, expect, it } from "vite-plus/test";

import { purgeDirectory, type PurgeEntry } from "./purgeDirectory";

/** A file tree over paths: a path ending in `/` is a folder. */
function tree(paths: ReadonlyArray<string>) {
  const present = new Set(paths);
  const entry = (uri: string): PurgeEntry => ({
    uri,
    isDirectory: uri.endsWith("/"),
    list: () =>
      [...present]
        .filter((path) => path !== uri && path.startsWith(uri))
        .filter((path) => !path.slice(uri.length).replace(/\/$/, "").includes("/"))
        .map(entry),
    delete: () => {
      if (uri.endsWith("locked.bin")) throw new Error("EPERM");
      for (const path of present) if (path.startsWith(uri)) present.delete(path);
    },
  });
  return { root: entry("file:///cache/noli-cache/"), present };
}

describe("purging the cache directory", () => {
  it("deletes everything but what is kept and the folders around it", () => {
    const files = tree([
      "file:///cache/noli-cache/",
      "file:///cache/noli-cache/upload-1",
      "file:///cache/noli-cache/downloads/",
      "file:///cache/noli-cache/downloads/1/",
      "file:///cache/noli-cache/downloads/1/report.pdf",
      "file:///cache/noli-cache/downloads/2/",
      "file:///cache/noli-cache/downloads/2/shared.png",
      "file:///cache/noli-cache/previews/",
      "file:///cache/noli-cache/previews/a.png",
    ]);
    const kept = new Set(["file:///cache/noli-cache/downloads/2"]);

    expect(purgeDirectory(files.root, (uri) => kept.has(uri))).toBe(false);
    expect([...files.present].sort()).toEqual([
      "file:///cache/noli-cache/",
      "file:///cache/noli-cache/downloads/",
      "file:///cache/noli-cache/downloads/2/",
      "file:///cache/noli-cache/downloads/2/shared.png",
    ]);
  });

  it("goes on past a file that will not go", () => {
    const files = tree([
      "file:///cache/noli-cache/",
      "file:///cache/noli-cache/locked.bin",
      "file:///cache/noli-cache/other",
    ]);
    expect(purgeDirectory(files.root, () => false)).toBe(false);
    expect([...files.present].sort()).toEqual([
      "file:///cache/noli-cache/",
      "file:///cache/noli-cache/locked.bin",
    ]);
  });

  it("leaves a folder native code holds on background, and purges it at launch", () => {
    const paths = [
      "file:///cache/noli-cache/",
      "file:///cache/noli-cache/noli-preview-1/",
      "file:///cache/noli-cache/noli-preview-1/.noli-hold",
      "file:///cache/noli-cache/noli-preview-1/report.pdf",
      "file:///cache/noli-cache/.noli-hold-3/",
      "file:///cache/noli-cache/.noli-hold-3/.noli-hold",
      "file:///cache/noli-cache/noli-preview-2/",
      "file:///cache/noli-cache/noli-preview-2/old.pdf",
      "file:///cache/noli-cache/noli-preview-2/.noli-hold-x/",
      "file:///cache/noli-cache/noli-preview-2/.noli-hold-x/.noli-hold",
    ];
    const background = tree(paths);
    expect(purgeDirectory(background.root, () => false, { honourHoldMarkers: true })).toBe(false);
    expect([...background.present].sort()).toEqual(paths.slice(0, 6).sort());

    const launch = tree(paths);
    expect(purgeDirectory(launch.root, () => false, { honourHoldMarkers: false })).toBe(true);
    expect([...launch.present]).toEqual(["file:///cache/noli-cache/"]);
  });

  it("compares a name with a stray percent sign as it is", () => {
    const files = tree(["file:///cache/noli-cache/", "file:///cache/noli-cache/100%/"]);
    const kept = new Set(["file:///cache/noli-cache/100%"]);
    expect(purgeDirectory(files.root, (uri) => kept.has(uri))).toBe(false);
    expect(files.present.has("file:///cache/noli-cache/100%/")).toBe(true);
  });
});
