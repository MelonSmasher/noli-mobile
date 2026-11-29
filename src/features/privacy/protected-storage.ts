import { Directory } from "expo-file-system";
import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";

import { type CacheDiscard, noliVault, type NoliVaultModule } from "../../../modules/noli-vault";
import type { FileStore } from "../../storage/files";
import { ExpoFileStore } from "../../storage/native/expo-files";

export type { CacheDiscard } from "../../../modules/noli-vault";

/**
 * The cache cannot be opened now. `locked`: the device has not been unlocked
 * since it started (the key is held but not released); retry after
 * `onProtectedDataAvailable`. `unavailable`: the keystore failed, or the app
 * was built without SQLCipher. Either way nothing was opened or erased.
 */
export class ProtectedStorageUnavailable extends Error {
  constructor(readonly state: "locked" | "unavailable") {
    super(
      state === "locked"
        ? "The cache is locked until this device is unlocked."
        : "The cache key is unavailable, so the cache stays closed.",
    );
    this.name = "ProtectedStorageUnavailable";
  }
}

export interface ProtectedStorage {
  /** The SQLCipher database, keyed natively; apply the connection pragmas as usual. */
  readonly database: SQLiteDatabase;
  /** Attachment files, sealed natively with AES-GCM. */
  readonly files: FileStore;
  /** Set when an unreadable cache (restored without its key, or not opened by it) was erased. */
  readonly discarded: CacheDiscard | null;
}

/**
 * Attachment files sealed by the vault: `write` and `read` encrypt and
 * decrypt natively under the file key; `rename`, `remove` and `list` work on
 * the ciphertext files as they are.
 */
export class SealedFileStore extends ExpoFileStore {
  constructor(
    directory: Directory,
    private readonly vault: Pick<NoliVaultModule, "sealedWrite" | "sealedRead"> = noliVault(),
  ) {
    super(directory);
  }

  override write(name: string, bytes: Uint8Array, options?: { append?: boolean }): Promise<void> {
    return this.vault.sealedWrite(name, bytes, options?.append ?? false);
  }

  override read(name: string): Promise<Uint8Array> {
    return this.vault.sealedRead(name);
  }
}

/**
 * Opens the phone's protected cache in `root`: prepares the
 * vault, which registers the database file natively so expo-sqlite's
 * connection is keyed inside SQLite's open, then opens the database and the
 * sealed attachment directory. Throws `ProtectedStorageUnavailable` when the
 * key is locked or unavailable; nothing is opened then.
 */
export async function openProtectedStorage(
  root: Directory,
  names: { readonly database: string; readonly attachments: string },
): Promise<ProtectedStorage> {
  const cache = await noliVault().prepareCache(root.uri, names.database, names.attachments);
  if (cache.state !== "ready") throw new ProtectedStorageUnavailable(cache.state);
  const database = await openDatabaseAsync(names.database, {}, root.uri);
  return {
    database,
    files: new SealedFileStore(new Directory(root, names.attachments)),
    discarded: cache.discarded,
  };
}
