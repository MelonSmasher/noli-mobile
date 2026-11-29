import { requireNativeModule } from "expo";

interface NoliStorageModule {
  /**
   * iOS: creates the directory under Application Support, excludes it from
   * backup and returns its file URL. (Android excludes its directory through
   * the manifest rules of plugins/withNoBackupStorage.cjs.)
   */
  prepareStorageDirectory(name: string): string;
  /** iOS: whether the file or directory at `uri` is excluded from backup. */
  isExcludedFromBackup(uri: string): boolean;
  /**
   * Android: copies a shared content:// (or file://) URI to the file URI `to`
   * as one sequential stream, stopping past `maxBytes`: the size, or `null`
   * (and no `to`) when larger. Works on pipes; never asks for the size.
   */
  copyContentBounded(from: string, to: string, maxBytes: number): Promise<number | null>;
}

let native: NoliStorageModule | null = null;

/** The native module, loaded on first use. */
export function noliStorage(): NoliStorageModule {
  return (native ??= requireNativeModule<NoliStorageModule>("NoliStorage"));
}
