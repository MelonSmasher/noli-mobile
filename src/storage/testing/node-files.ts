import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { FileStore } from "../files";

/** `FileStore` over a directory with `node:fs`, for tests. */
export class NodeFileStore implements FileStore {
  constructor(readonly directory: string) {}

  async write(name: string, bytes: Uint8Array, options?: { append?: boolean }): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, name);
    if (options?.append) await appendFile(file, bytes);
    else await writeFile(file, bytes);
  }

  async read(name: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(path.join(this.directory, name)));
  }

  async rename(from: string, to: string): Promise<void> {
    await rename(path.join(this.directory, from), path.join(this.directory, to));
  }

  async remove(name: string): Promise<void> {
    await rm(path.join(this.directory, name), { force: true });
  }

  async list(): Promise<string[]> {
    try {
      return (await readdir(this.directory)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
}
