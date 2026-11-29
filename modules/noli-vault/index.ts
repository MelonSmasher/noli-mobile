import { NativeModule, requireNativeModule } from "expo";

/**
 * The cache vault: `NoliVaultModule.swift` / `NoliVaultModule.kt`.
 *
 * The cache keys live in the Keychain (iOS) or under a Keystore key
 * (Android) and never cross into JavaScript: `prepareCache` registers the
 * database file natively, so every expo-sqlite connection to it is keyed (or
 * refused) inside SQLite's open, and sealed attachment files are encrypted
 * and decrypted natively. Values here carry states and attachment content
 * only.
 */
export type CacheDiscard = "key_missing" | "undecryptable";

export type CacheState =
  | {
      readonly state: "ready";
      /** Why an unreadable cache was erased and replaced by an empty one, if it was. */
      readonly discarded: CacheDiscard | null;
    }
  | { readonly state: "locked" }
  | { readonly state: "unavailable" };

type VaultEvents = {
  /** The device was unlocked: a `locked` cache can be prepared again. */
  protectedDataAvailable: () => void;
};

export declare class NoliVaultModule extends NativeModule<VaultEvents> {
  /**
   * Prepares the cache in `directory` (a file URL): `database` is the
   * SQLite file name, `attachments` the sealed-file directory name. Call
   * before opening the database; a database opened while the cache is not
   * `ready` fails to open.
   */
  prepareCache(directory: string, database: string, attachments: string): Promise<CacheState>;
  /** Seals `bytes` into the attachment file `name`, replacing it unless `append`. */
  sealedWrite(name: string, bytes: Uint8Array, append: boolean): Promise<void>;
  /** The plaintext of the attachment file `name`. */
  sealedRead(name: string): Promise<Uint8Array>;
}

/** Native error codes of the sealed-file calls. */
export const VAULT_ERRORS = {
  notReady: "ERR_CACHE_NOT_READY",
  path: "ERR_VAULT_PATH",
  unreadable: "ERR_SEALED_FILE_UNREADABLE",
  io: "ERR_SEALED_FILE_IO",
} as const;

let native: NoliVaultModule | null = null;

/** The native module, loaded on first use. */
export function noliVault(): NoliVaultModule {
  return (native ??= requireNativeModule<NoliVaultModule>("NoliVault"));
}
