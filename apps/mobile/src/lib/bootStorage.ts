import { msg } from "gt-react-native";
import { Alert, AppState } from "react-native";

import { noliStorage } from "../../modules/noli-storage";
import { m } from "../i18n/messages";
import { waitForProtectedData } from "./protectedData";
import { storageGate, type StorageGateSteps } from "./storageGate";
import { whenStorageProtected } from "./storageProtection";

function nativeSteps(): StorageGateSteps {
  let asked = false;
  return {
    waitForProtectedData,
    whenBackstopHolds: whenStorageProtected,
    runLegacyWipe: () => noliStorage().runLegacyWipe(),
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
  return storageGate.start(steps).catch((cause: unknown) => {
    // A step threw where it should only have waited: storage stays closed, and the user is told.
    steps.warn("[storage] the storage gate stopped", cause);
    steps.onStuck();
  });
}
