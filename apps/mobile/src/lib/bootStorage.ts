import { getCurrentMessages, msg, onCurrentMessagesChange } from "gt-react-native";
import { Alert, AppState, Platform } from "react-native";

import { noliStorage } from "../../modules/noli-storage";
import { type CacheDiscard, noliVault, VAULT_ERRORS } from "../../modules/noli-vault";
import { m } from "../i18n/messages";
import { waitForProtectedData } from "./protectedData";
import {
  storageGate,
  type OpenedStorage,
  type StorageGateSteps,
  type StorageOpening,
} from "./storageGate";
import { whenStorageProtected } from "./storageProtection";
import { createLocalDataReset, type LocalDataReset } from "./localDataReset";
import { presentDiscardNotice } from "./discardNotice";
import { markStorageStuck } from "./storageStuck";

/** The backup-excluded directory of the database and sealed files, beside the wipe's marker. */
const STORAGE_DIRECTORY = "noli-storage";
/** Upstream's client database, renamed. */
const DATABASE_NAME = "noli-client.db";
/** The vault's sealed files. */
const SEALED_DIRECTORY = "sealed";

/**
 * Why the vault replaced the database, kept across attempts: the first attempt's reason. The vault
 * reports its note again at every ready until the notice is acknowledged.
 */
let discarded: CacheDiscard | null = null;
/** The storage directory's file URL, for acknowledging that discard once its notice is shown. */
let storageDirectory: string | null = null;

/**
 * Steps 3 and 4 of the gate: the vault holds the database key in SQLite's keying extension, then
 * expo-sqlite opens the database, which the extension keys inside SQLite's own open.
 */
async function openStorage(): Promise<StorageOpening<OpenedStorage>> {
  const directory = noliStorage().prepareStorageDirectory(STORAGE_DIRECTORY);
  storageDirectory = directory;
  const cache = await noliVault().prepareCache(directory, DATABASE_NAME, SEALED_DIRECTORY);
  if (cache.state !== "ready") return cache;
  discarded ??= cache.discarded;
  const SQLite = require("expo-sqlite") as typeof import("expo-sqlite");
  const database = await SQLite.openDatabaseAsync(DATABASE_NAME, {}, directory);
  // Before anything else can write, so no two connections race to create tables.
  const { migrateClientDatabase } =
    require("../persistence/mobile-database") as typeof import("../persistence/mobile-database");
  try {
    await migrateClientDatabase(database);
  } catch (cause) {
    // The gate tries again with a new connection; this one must not stay open.
    await database.closeAsync().catch(() => undefined);
    throw cause;
  }
  const sealedDirectoryUri = `${directory.replace(/\/+$/, "")}/${SEALED_DIRECTORY}`;
  return { state: "ready", storage: { database, discarded, sealedDirectoryUri } };
}

/** The gate's retry listeners, for a reset to run one at once. */
const retryNow = new Set<() => void>();
/** Whether the gate stopped for good this launch: only a relaunch can open storage then. */
let gateStopped = false;
/** Keeps a reset and the gate's attempts apart, and allows it only after the vault's key failed. */
const localData = createLocalDataReset();

function nativeSteps(): StorageGateSteps<OpenedStorage> {
  return {
    waitForProtectedData,
    whenBackstopHolds: whenStorageProtected,
    runLegacyWipe: () => noliStorage().runLegacyWipe(),
    openStorage: () =>
      localData.opening(openStorage, (opening) =>
        opening.state === "ready"
          ? "opened"
          : opening.state === "locked"
            ? "locked"
            : "vault-unavailable",
      ),
    onRetrySignal: (listener) => {
      const unlock = noliStorage().addListener("protectedDataAvailable", listener);
      const foreground = AppState.addEventListener("change", (state) => {
        if (state === "active") listener();
      });
      retryNow.add(listener);
      return {
        remove: () => {
          unlock.remove();
          foreground.remove();
          retryNow.delete(listener);
        },
      };
    },
    // The app does not load until the gate opens (it keeps retrying on unlock and foreground):
    // until then the launch root shows a still screen, in the device's language, that says so
    // and offers to reset the local data (StorageStuckScreen).
    onStuck: markStorageStuck,
    warn: (message, cause) => console.warn(message, cause),
  };
}

/**
 * Starts the storage gate (storageGate.ts) with its native steps, once per launch. index.ts calls
 * it before any storage consumer loads, and loads the app once `whenStorageReady` settles.
 */
export function bootStorage(): Promise<void> {
  const steps = nativeSteps();
  void storageGate.whenStorageOpened().then(({ discarded }) => {
    if (discarded !== null) noticeDiscardedStorage();
  });
  return storageGate.start(steps).catch((cause: unknown) => {
    // A step threw where it should only have waited: storage stays closed, and the user is told.
    gateStopped = true;
    steps.warn("[storage] the storage gate stopped", cause);
    steps.onStuck();
  });
}

/**
 * Whether storage stays closed because the vault could not use its key, so a reset erases only
 * what that key already made unreadable. A lock, a failed migration or the 0.1.x wipe isn't that.
 * Android 8–12 only (issue #76): elsewhere no keystore failure is known to be permanent, and the
 * vault refuses the reset (modules/noli-vault).
 */
export function canResetLocalData(): boolean {
  return resetSupported() && localData.allowed();
}

/** API 33 is Android 13, where the Keystore's codes tell a gone key apart. */
function resetSupported(): boolean {
  return Platform.OS === "android" && Number(Platform.Version) < 33;
}

/**
 * Erases what storage that stays closed holds, at the user's confirmed request: the vault's keys,
 * then the encrypted database (cached chats, drafts, the outbox, settings) and the sealed files.
 * The Mesh identity and the paired machines are other stores, and stay. Then the gate tries again.
 * Declined if storage opened meanwhile, or no longer fails on the key (see createLocalDataReset).
 */
export function resetLocalData(): Promise<LocalDataReset> {
  return localData.reset({
    resetCache: async () => {
      const directory = noliStorage().prepareStorageDirectory(STORAGE_DIRECTORY);
      const vault = noliVault();
      if (!resetSupported() || vault.resetCache === undefined) return false;
      try {
        await vault.resetCache(directory, DATABASE_NAME, SEALED_DIRECTORY);
        return true;
      } catch (cause) {
        if ((cause as { code?: unknown } | null)?.code === VAULT_ERRORS.readable) return false;
        throw cause;
      }
    },
    gateStopped: () => gateStopped,
    retry: () => {
      for (const listener of retryNow) listener();
    },
    warn: (message, cause) => console.warn(message, cause),
  });
}

/**
 * The vault found a database it could not open (restored without its key, or not opened by it)
 * and replaced it with an empty one. What the machines hold comes back; what was only here is lost.
 */
function noticeDiscardedStorage(): void {
  // Storage opens before the app's I18nProvider mounts: wait for it, so the notice is translated.
  if (getCurrentMessages() !== undefined) {
    showDiscardedStorage();
    return;
  }
  const stop = onCurrentMessagesChange(() => {
    if (getCurrentMessages() === undefined) return;
    stop();
    showDiscardedStorage();
  });
}

function showDiscardedStorage(): void {
  const directory = storageDirectory;
  presentDiscardNotice({
    show: (dismissed) =>
      Alert.alert(
        m(msg("Noli started over on this device")),
        m(
          msg(
            "Noli couldn’t read the data it had saved on this device, so it erased it and started fresh. Your chats come back from your machines as they reconnect. Drafts and messages that hadn’t been sent are lost.",
          ),
        ),
        [{ text: m(msg("OK")), onPress: dismissed }],
        { onDismiss: dismissed },
      ),
    acknowledge: () =>
      directory === null
        ? Promise.resolve(false)
        : noliVault().acknowledgeDiscard(directory, DATABASE_NAME),
    warn: (message, cause) => console.warn(message, cause),
  });
}
