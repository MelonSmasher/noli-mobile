import type { EventSubscription } from "expo";

import { noliVault } from "../../../modules/noli-vault";

/**
 * Calls `listener` when the device is unlocked (iOS: protected data became
 * available; Android: the user unlocked or is present), when a `locked`
 * cache can be opened again. Kept apart from protected-storage.ts so the app
 * shell can mount the retry without loading expo-file-system or expo-sqlite.
 */
export function onProtectedDataAvailable(listener: () => void): EventSubscription {
  return noliVault().addListener("protectedDataAvailable", listener);
}
