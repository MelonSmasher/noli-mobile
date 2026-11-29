import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import type { ShareFiles } from "../inbox";

/** `ShareFiles` over the test machine's file system (paths, not URIs). */
export function nodeFiles(unreadable: ReadonlySet<string> = new Set()): ShareFiles {
  return {
    list: (directory) => (existsSync(directory) ? readdirSync(directory).sort() : []),
    exists: (path) => existsSync(path),
    readText: (path) => readFileSync(path, "utf8"),
    writeText: (path, text) => writeFileSync(path, text),
    readBytes: async (path) => {
      if (unreadable.has(path)) throw new Error("Permission denial");
      return new Uint8Array(readFileSync(path));
    },
    copyBounded: async (from, to, maxBytes) => {
      if (unreadable.has(from)) throw new Error("Permission denial");
      const chunk = Buffer.alloc(64 * 1024);
      const source = openSync(from, "r");
      rmSync(to, { force: true });
      let total = 0;
      try {
        for (;;) {
          const read = readSync(source, chunk, 0, chunk.length, null);
          if (read === 0) return total;
          total += read;
          if (total > maxBytes) {
            rmSync(to, { force: true });
            return null;
          }
          appendFileSync(to, chunk.subarray(0, read));
        }
      } finally {
        closeSync(source);
      }
    },
    makeDirectory: (path) => mkdirSync(path, { recursive: true }),
    copyDirectory: (from, to) => cpSync(from, to, { recursive: true }),
    move: (from, to) => renameSync(from, to),
    remove: (path) => rmSync(path, { recursive: true, force: true }),
  };
}
