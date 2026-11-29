/**
 * The app-private, no-backup directory attachment files live in. The app
 * implements it over expo-file-system (`native/expo-files.ts`), tests over
 * `node:fs`. Names are flat file names chosen by the attachment store.
 */
export interface FileStore {
  /** Writes `bytes`, replacing the file unless `append` is set. */
  write(name: string, bytes: Uint8Array, options?: { readonly append?: boolean }): Promise<void>;
  read(name: string): Promise<Uint8Array>;
  /** Replaces `to` with `from` in one step. */
  rename(from: string, to: string): Promise<void>;
  /** Removes a file; a missing file is not an error. */
  remove(name: string): Promise<void>;
  list(): Promise<string[]>;
}
