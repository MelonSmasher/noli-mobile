import { noliVault } from "../../modules/noli-vault";
import { COMPOSER_ATTACHMENT_DIRECTORY } from "./composerAttachmentFiles";
import { makeComposerAttachmentVault } from "./composerAttachmentVault";
import type { ComposerAttachmentStore } from "./composerAttachmentStore";
import { holdWhileInUse, purgedCacheDirectoryUri } from "./purgedCacheFiles";
import { storageGate } from "./storageGate";

const CHUNK_BYTES = 256 * 1024;

const fileSystem = () => require("expo-file-system") as typeof import("expo-file-system");

/** Composer attachments: sealed by the vault, read from working copies in the purged cache. */
export const composerAttachmentVault = makeComposerAttachmentVault({
  files: {
    exists: (uri) => new (fileSystem().File)(uri).exists,
    readChunks: async (uri, onChunk) => {
      const { File, FileMode } = fileSystem();
      const handle = new File(uri).open(FileMode.ReadOnly);
      try {
        let first = true;
        while (true) {
          const chunk = await handle.readBytes(CHUNK_BYTES);
          if (chunk.byteLength > 0 || first) await onChunk(chunk);
          if (chunk.byteLength === 0) break;
          first = false;
        }
      } finally {
        handle.close();
      }
    },
    writeBytes: async (uri, bytes) => {
      const { File, FileMode } = fileSystem();
      const file = new File(uri);
      file.create({ intermediates: true, overwrite: true });
      const handle = file.open(FileMode.WriteOnly);
      try {
        await handle.writeBytes(bytes);
      } finally {
        handle.close();
      }
    },
    remove: (uri) => {
      const file = new (fileSystem().File)(uri);
      if (file.exists) file.delete();
    },
  },
  seal: {
    sealedWrite: (name, bytes, append) => noliVault().sealedWrite(name, bytes, append),
    sealedRead: (name) => noliVault().sealedRead(name),
    removeSealed: (name) => {
      const directory = storageGate.openedStorage()?.sealedDirectoryUri;
      if (directory === undefined) throw new Error("Storage is not open yet.");
      const file = new (fileSystem().File)(`${directory}/${name}`);
      if (file.exists) file.delete();
    },
  },
  workingDirectoryUri: () =>
    `${purgedCacheDirectoryUri().replace(/\/+$/, "")}/${COMPOSER_ATTACHMENT_DIRECTORY}`,
});

/** The app's composer attachment store: sealed by the vault, read from held working copies. */
export const composerAttachmentVaultStore: ComposerAttachmentStore = {
  directory: () => ({ root: purgedCacheDirectoryUri(), name: COMPOSER_ATTACHMENT_DIRECTORY }),
  seal: (uri) => composerAttachmentVault.seal(uri),
  acquire: async (uri) => {
    const working = composerAttachmentVault.workingUri(uri);
    if (working === null) return null;
    // Held before it is written, so a purge cannot remove it before the caller reads it.
    const release = holdWhileInUse(working);
    try {
      const ready = await composerAttachmentVault.ensure(uri);
      return ready === null ? (release(), null) : { uri: ready, release };
    } catch (error) {
      release();
      throw error;
    }
  },
  remove: async (uri) => composerAttachmentVault.remove(uri),
};
