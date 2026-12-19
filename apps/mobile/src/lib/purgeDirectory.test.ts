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
});
