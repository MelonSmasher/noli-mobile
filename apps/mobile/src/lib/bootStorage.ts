import { msg } from "gt-react-native";
import { AppState } from "react-native";

import { noliStorage } from "../../modules/noli-storage";
import * as Dialog from "../components/ui/Dialog";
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
      Dialog.alert(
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
  return storageGate.start(nativeSteps());
}
