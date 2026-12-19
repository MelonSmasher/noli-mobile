import { msg } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { noliStorage } from "../../modules/noli-storage";
import * as Dialog from "../components/ui/Dialog";
import { m } from "../i18n/messages";
import { whenProtectedDataAvailable } from "./protectedData";
import { protectUntilDone } from "./storageBackstopRetry";
import { holdStorageUntil } from "./storageProtection";

function protectAppDirectories(): boolean {
  try {
    noliStorage().protectAppDirectories();
    return true;
  } catch (error) {
    console.warn("[storage] could not protect the app's directories", error);
    return false;
  }
}

// Before any storage consumer starts: on iOS, Documents and Application Support stay out of backups
// and readable after the first unlock (section 9.3 of .noli-port/PORT-PLAN.md). Saved data stays
// closed until that holds.
if (Platform.OS === "ios") {
  holdStorageUntil(
    protectUntilDone({
      protect: protectAppDirectories,
      whenAvailable: whenProtectedDataAvailable,
      onForeground: (listener) =>
        AppState.addEventListener("change", (state) => {
          if (state === "active") listener();
        }),
      onRefused: () =>
        Dialog.alert(
          m(msg("Noli can’t protect its data")),
          m(
            msg(
              "iOS didn’t let Noli keep its data out of backups, so Noli won’t open your saved data yet. Switch to another app and back to try again.",
            ),
          ),
        ),
    }),
  );
}
