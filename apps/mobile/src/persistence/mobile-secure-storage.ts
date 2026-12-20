import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureStore from "expo-secure-store";

import { MobileSecureStorage, MobileSecureStorageError } from "./mobile-secure-storage-service";

export { MobileSecureStorage, MobileSecureStorageError } from "./mobile-secure-storage-service";

// Cannot migrate to another device through a backup or restore, and a background launch can read
// it once the phone has been unlocked since it started (section 9.3 of .noli-port/PORT-PLAN.md).
const deviceOnly = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const make = MobileSecureStorage.of({
  getItem: Effect.fn("MobileSecureStorage.getItem")((key) =>
    Effect.tryPromise({
      try: () => SecureStore.getItemAsync(key, deviceOnly),
      catch: (cause) => new MobileSecureStorageError({ operation: "read", key, cause }),
    }),
  ),
  setItem: Effect.fn("MobileSecureStorage.setItem")((key, value) =>
    Effect.tryPromise({
      try: () => SecureStore.setItemAsync(key, value, deviceOnly),
      catch: (cause) => new MobileSecureStorageError({ operation: "write", key, cause }),
    }),
  ),
  removeItem: Effect.fn("MobileSecureStorage.removeItem")((key) =>
    Effect.tryPromise({
      try: () => SecureStore.deleteItemAsync(key, deviceOnly),
      catch: (cause) => new MobileSecureStorageError({ operation: "delete", key, cause }),
    }),
  ),
});

export const layer = Layer.succeed(MobileSecureStorage, make);
