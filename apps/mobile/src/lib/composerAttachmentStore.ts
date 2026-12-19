/**
 * Where composer attachment files live (section 9.3 of .noli-port/PORT-PLAN.md). The app's store
 * seals each one through the vault and keeps the plaintext the app reads as a working copy in the
 * purged cache directory, written again from the sealed file after a purge.
 */
export interface ComposerAttachmentStore {
  /** The folder new attachment files are written into, as a root and a folder name. */
  readonly directory: () => { readonly root: string; readonly name: string };
  /** Makes the attachment file just written at `uri` lasting. */
  readonly seal: (uri: string) => Promise<void>;
  /**
   * A readable copy of an attachment this app owns, kept through purges until released; null for
   * any other URI (a picked file, a URL), which is read as it is.
   */
  readonly acquire: (uri: string) => Promise<ComposerAttachmentLease | null>;
  /** Deletes an attachment this app owns; any other URI is left alone. */
  readonly remove: (uri: string) => Promise<void>;
}

export interface ComposerAttachmentLease {
  readonly uri: string;
  readonly release: () => void;
}

let storeForTests: ComposerAttachmentStore | undefined;

export function composerAttachmentStore(): ComposerAttachmentStore {
  return (
    storeForTests ??
    (require("./composerAttachmentVaultNative") as typeof import("./composerAttachmentVaultNative"))
      .composerAttachmentVaultStore
  );
}

/** Tests only: replaces the sealed store, which needs the native vault. */
export function setComposerAttachmentStoreForTests(store: ComposerAttachmentStore | undefined) {
  storeForTests = store;
}

/** Seals what earlier 0.2 builds left as plaintext in Documents; App starts it after the gate. */
export function installLegacyComposerAttachmentSealing(): () => void {
  if (storeForTests === undefined) {
    void (
      require("./composerAttachmentVaultNative") as typeof import("./composerAttachmentVaultNative")
    )
      .sealLegacyComposerAttachments()
      .catch((cause: unknown) =>
        console.warn("[composer-attachments] could not seal earlier attachment files", cause),
      );
  }
  return () => {};
}

/** The readable URI of an attachment file, written again from its sealed copy if a purge removed it. */
export async function readableComposerAttachmentUri(uri: string): Promise<string> {
  const lease = await composerAttachmentStore().acquire(uri);
  lease?.release();
  return lease?.uri ?? uri;
}
