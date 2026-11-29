import { Directory, Paths } from "expo-file-system";
import { Platform } from "react-native";

import { noliStorage } from "../../../modules/noli-storage";
import { openProtectedStorage } from "../../features/privacy/protected-storage";
import { Storage } from "../storage";
import { ExpoSqliteDriver } from "./expo-driver";
import paths from "./storage-paths.json";

/**
 * The app-private directory holding the cache database and attachment
 * files. iOS: under Application Support, excluded from backup by the
 * NoliStorage module. Android: `files/noli-storage`, excluded from cloud
 * backup and device transfer by the rules plugins/withNoBackupStorage.cjs
 * installs (every domain).
 */
export const STORAGE_DIRECTORY = paths.directory;
export const DATABASE_NAME = paths.database;
export const ATTACHMENTS_DIRECTORY = paths.attachments;

export function storageDirectory(): Directory {
  if (Platform.OS === "ios") {
    return new Directory(noliStorage().prepareStorageDirectory(STORAGE_DIRECTORY));
  }
  const directory = new Directory(Paths.document, STORAGE_DIRECTORY);
  directory.create({ intermediates: true, idempotent: true });
  return directory;
}

/**
 * Why the protected cache was wiped and a new key made:
 * the key was missing (a restore or reinstall) or could not decrypt it.
 */
export type CacheDiscard = "key_missing" | "undecryptable" | null;

export interface OpenedAppStorage {
  readonly storage: Storage;
  readonly discarded: CacheDiscard;
}

/**
 * Opens the phone's store: the SQLCipher database in the no-backup
 * directory, keyed natively by noli-vault, and the sealed attachment files
 * beside it. Rejects with `ProtectedStorageUnavailable`
 * (`state` "locked" or "unavailable") when the key cannot be used; nothing
 * is opened then and the caller retries.
 */
export async function openAppStorage(): Promise<OpenedAppStorage> {
  const opened = await openProtectedStorage(storageDirectory(), {
    database: DATABASE_NAME,
    attachments: ATTACHMENTS_DIRECTORY,
  });
  const driver = await ExpoSqliteDriver.create(opened.database);
  const storage = await Storage.open({ driver, files: opened.files });
  return { storage, discarded: opened.discarded };
}
