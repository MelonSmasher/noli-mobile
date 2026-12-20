import { msg } from "gt-react-native";
import { Alert, AppState } from "react-native";

import { noliStorage } from "../../modules/noli-storage";
import { type CacheDiscard, noliVault } from "../../modules/noli-vault";
import { m } from "../i18n/messages";
import { waitForProtectedData } from "./protectedData";
import {
  storageGate,
  type OpenedStorage,
  type StorageGateSteps,
  type StorageOpening,
} from "./storageGate";
import { whenStorageProtected } from "./storageProtection";
import { markStorageStuck } from "./storageStuck";

/** The backup-excluded directory of the database and sealed files, beside the wipe's marker. */
const STORAGE_DIRECTORY = "noli-storage";
/** Upstream's client database, renamed. */
const DATABASE_NAME = "noli-client.db";
/** The vault's sealed files. */
const SEALED_DIRECTORY = "sealed";

/** Why the vault replaced the database, kept across attempts: a retry's prepare reports none. */
let discarded: CacheDiscard | null = null;

/**
 * Steps 3 and 4 of the gate: the vault holds the database key in SQLite's keying extension, then
 * expo-sqlite opens the database, which the extension keys inside SQLite's own open.
 */
async function openStorage(): Promise<StorageOpening<OpenedStorage>> {
  const directory = noliStorage().prepareStorageDirectory(STORAGE_DIRECTORY);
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

function nativeSteps(): StorageGateSteps<OpenedStorage> {
  let asked = false;
  return {
    waitForProtectedData,
    whenBackstopHolds: whenStorageProtected,
    runLegacyWipe: () => noliStorage().runLegacyWipe(),
    openStorage,
    onRetrySignal: (listener) => {
      const unlock = noliStorage().addListener("protectedDataAvailable", listener);
      const foreground = AppState.addEventListener("change", (state) => {
        if (state === "active") listener();
      });
      return {
        remove: () => {
          unlock.remove();
          foreground.remove();
        },
      };
    },
    onStuck: () => {
      if (asked) return;
      asked = true;
      // The app does not load until the gate opens (it keeps retrying on unlock and foreground):
      // until then, or a relaunch, the launch root shows the same words once the alert is gone.
      markStorageStuck();
      // The system alert, not the app's Dialog: its host mounts with the app, after the gate.
      Alert.alert(
        m(msg("Noli can’t open its data")),
        m(
          msg(
            "Noli couldn’t finish preparing its storage, so it won’t open your saved data yet. Close Noli and open it again.",
          ),
        ),
      );
    },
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
    steps.warn("[storage] the storage gate stopped", cause);
    steps.onStuck();
  });
}

/**
 * The vault found a database it could not open (restored without its key, or not opened by it)
 * and replaced it with an empty one. What the machines hold comes back; what was only here is lost.
 */
function noticeDiscardedStorage(): void {
  Alert.alert(
    m(msg("Noli started over on this device")),
    m(
      msg(
        "Noli couldn’t read the data it had saved on this device, so it erased it and started fresh. Your chats come back from your machines as they reconnect. Drafts and messages that hadn’t been sent are lost.",
      ),
    ),
  );
}
