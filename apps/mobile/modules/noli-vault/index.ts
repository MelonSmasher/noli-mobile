import { requireNativeModule } from "expo";

/**
 * The cache vault (`NoliVaultModule.swift` / `.kt`). Its keys never reach JavaScript: the database
 * is keyed inside SQLite's open, and sealed files are encrypted natively. A `locked` cache is
 * prepared again after noli-storage's unlock event.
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

export interface NoliVaultModule {
  /**
   * Prepares the cache in `directory` (a file URL): `database` is the
   * SQLite file name, `attachments` the sealed-file directory name. Call
   * before opening the database; a database opened while the cache is not
   * `ready` fails to open.
   */
  prepareCache(directory: string, database: string, attachments: string): Promise<CacheState>;
  /**
   * Removes the note of a discard that `prepareCache` reported, once the app has shown its notice:
   * until then each `ready` reports it again. Resolves false when the note is still there.
   */
  acknowledgeDiscard(directory: string, database: string): Promise<boolean>;
  /**
   * Android only (#76): erases the keys, database and attachment files at the user's request. It
   * erases nothing unless the Keystore refuses the key for good (else `ERR_CACHE_READABLE`), and
   * rejects with `ERR_CACHE_RESET` if the keys or a file can't be removed.
   */
  resetCache?(directory: string, database: string, attachments: string): Promise<void>;
  /** Seals `bytes` into the attachment file `name`, replacing it unless `append`. */
  sealedWrite(name: string, bytes: Uint8Array, append: boolean): Promise<void>;
  /** The plaintext of the attachment file `name`. */
  sealedRead(name: string): Promise<Uint8Array>;
  /**
   * Seals the whole file at `from` into the attachment file `name`, with memory bounded by one
   * record. It is published only once complete: a failure leaves no shorter file.
   */
  sealedWriteFile(name: string, from: string): Promise<void>;
  /** Decrypts the attachment file `name` into the file at `to`, with memory bounded by one record. */
  sealedRestore(name: string, to: string): Promise<void>;
}

/** Native error codes of the sealed-file calls. */
export const VAULT_ERRORS = {
  notReady: "ERR_CACHE_NOT_READY",
  path: "ERR_VAULT_PATH",
  unreadable: "ERR_SEALED_FILE_UNREADABLE",
  io: "ERR_SEALED_FILE_IO",
  reset: "ERR_CACHE_RESET",
  readable: "ERR_CACHE_READABLE",
} as const;

let native: NoliVaultModule | null = null;

/** The native module, loaded on first use. */
export function noliVault(): NoliVaultModule {
  return (native ??= requireNativeModule<NoliVaultModule>("NoliVault"));
}
