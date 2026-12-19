import { Platform } from "react-native";

import { noliStorage } from "../../modules/noli-storage";

// Before any storage consumer starts: on iOS, Documents and Application Support stay out of
// backups and readable after the first unlock (section 9.3 of .noli-port/PORT-PLAN.md).
if (Platform.OS === "ios") {
  try {
    noliStorage().protectAppDirectories();
  } catch (error) {
    // Before the first unlock the directories may not take new attributes; the next launch does.
    console.warn("[storage] could not protect the app's directories", error);
  }
}
