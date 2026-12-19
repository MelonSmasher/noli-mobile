import { Platform } from "react-native";

import { noliStorage } from "../../modules/noli-storage";
import { whenProtectedDataAvailable } from "./protectedData";
import { protectWithRetry } from "./storageBackstopRetry";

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
// and readable after the first unlock (section 9.3 of .noli-port/PORT-PLAN.md).
if (Platform.OS === "ios") protectWithRetry(protectAppDirectories, whenProtectedDataAvailable);
