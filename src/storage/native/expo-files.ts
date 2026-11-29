import { Directory, File } from "expo-file-system";

import type { FileStore } from "../files";

/** `FileStore` over one app-private directory with expo-file-system. */
export class ExpoFileStore implements FileStore {
  constructor(private readonly directory: Directory) {
    directory.create({ intermediates: true, idempotent: true });
  }

  async write(name: string, bytes: Uint8Array, options?: { append?: boolean }): Promise<void> {
    await new File(this.directory, name).write(bytes, { append: options?.append ?? false });
  }

  read(name: string): Promise<Uint8Array> {
    return new File(this.directory, name).bytes();
  }

  async rename(from: string, to: string): Promise<void> {
    await new File(this.directory, from).move(new File(this.directory, to), { overwrite: true });
  }

  async remove(name: string): Promise<void> {
    const file = new File(this.directory, name);
    if (file.exists) file.delete();
  }

  async list(): Promise<string[]> {
    if (!this.directory.exists) return [];
    return this.directory
      .list()
      .filter((entry) => entry instanceof File)
      .map((entry) => entry.name)
      .sort();
  }
}
