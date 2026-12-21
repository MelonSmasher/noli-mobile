import { requireNativeModule } from "expo";

/** What `runLegacyWipe` did: ran the 0.1.x wipe now, or found that an earlier launch had. */
export type LegacyWipeOutcome = "wiped" | "already-done";

interface NoliStorageModule {
  /** `protectedDataAvailable`: the device was unlocked, so what it protects can be read now. */
  addListener(event: "protectedDataAvailable", listener: () => void): { remove(): void };
  /**
   * Creates the backup-excluded directory `name` and returns its file URL: under Application
   * Support on iOS (excluded from backup here), under `noBackupFilesDir` on Android.
   */
  prepareStorageDirectory(name: string): string;
  /**
   * The one directory for derived and temporary copies, `noli-cache` in the caches directory:
   * excluded from backup, with iOS file protection `complete`. Returns its file URL.
   */
  preparePurgedCacheDirectory(): string;
  /** iOS: gives a file moved or copied into that directory file protection `complete`. */
  protectPurgedFile(uri: string): void;
  /**
   * Android: clears the default WebView profile's HTTP cache, web storage (localStorage, IndexedDB,
   * Cache Storage, service workers) and cookies, which the app's react-native-webviews share. The
   * preview tunnel's profiles are left. iOS: nothing, since its WebViews keep nothing on disk.
   */
  clearWebViewData(): Promise<void>;
  /**
   * Android: from now on, clears the same data each time the app really leaves the foreground, not
   * while a picker, permission prompt or share sheet the app opened covers it. iOS: nothing.
   */
  clearWebViewDataOnBackground(): Promise<void>;
  /** A PNG (base64) of an encoded image (base64), scaled to fit `maxPixelSize`, made in memory. */
  pngThumbnailAsync(base64: string, maxPixelSize: number): Promise<string>;
  /**
   * Whether protected data can be read now. iOS: false before the first unlock and while the
   * device is locked. Android: whether credential-encrypted storage is unlocked.
   */
  isProtectedDataAvailable(): Promise<boolean>;
  /**
   * The one-time wipe of what Noli Mobile 0.1.x left (section 6.1 of .noli-port/PORT-PLAN.md):
   * the app's files, then its Keychain items or Keystore aliases, then a marker. Rejects when the
   * marker cannot be read (never taken as absent) or a step fails; it is safe to call again.
   */
  runLegacyWipe(): Promise<LegacyWipeOutcome>;
  /**
   * iOS: excludes Documents and Application Support from backup and gives them file protection
   * `completeUntilFirstUserAuthentication`. Throws when a directory is not out of backups, and
   * returns the file-protection refusals. Android excludes every domain through
   * plugins/withNoBackupStorage.cjs.
   */
  protectAppDirectories(): string[];
  /** iOS: the file protection class at `uri`, or null where the volume has none. */
  fileProtection(uri: string): string | null;
  /**
   * iOS: the modification time (ms since the epoch) of the file or directory at `uri`, or null when
   * it can't be read; a directory isn't sized first, as `Directory.info()` does.
   */
  modificationTime(uri: string): number | null;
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
