import { noliVault } from "../../modules/noli-vault";
import {
  COMPOSER_ATTACHMENT_DIRECTORY,
  ownedComposerAttachmentName,
} from "./composerAttachmentFiles";
import { makeComposerAttachmentVault } from "./composerAttachmentVault";
import type { ComposerAttachmentStore } from "./composerAttachmentStore";
import { waitForProtectedData } from "./protectedData";
import { holdWhileInUse, protectPurgedFile, purgedCacheDirectoryUri } from "./purgedCacheFiles";
import { storageGate } from "./storageGate";

const fileSystem = () => require("expo-file-system") as typeof import("expo-file-system");

function sealedDirectoryUri(): string {
  const directory = storageGate.openedStorage()?.sealedDirectoryUri;
  if (directory === undefined) throw new Error("Storage is not open yet.");
  return directory;
}

function removeFile(uri: string): void {
  const file = new (fileSystem().File)(uri);
  if (file.exists) file.delete();
}

/** Composer attachments: sealed by the vault, read from working copies in the purged cache. */
export const composerAttachmentVault = makeComposerAttachmentVault({
  files: {
    exists: (uri) => new (fileSystem().File)(uri).exists,
    move: (from, to) => {
      const { File } = fileSystem();
      removeFile(to);
      new File(from).moveSync(new File(to));
    },
    remove: removeFile,
  },
  seal: {
    // Read and sealed natively one record at a time, and published only once complete.
    sealedWriteFile: (name, from) => noliVault().sealedWriteFile(name, from),
    // Decrypted natively one record at a time, so a 50 MB attachment never sits in memory whole.
    sealedRestore: (name, to) => {
      const { Directory, File } = fileSystem();
      new Directory(new File(to).parentDirectory.uri).create({
        idempotent: true,
        intermediates: true,
      });
      return noliVault().sealedRestore(name, to);
    },
    removeSealed: (name) => removeFile(`${sealedDirectoryUri()}/${name}`),
  },
  workingDirectoryUri: () =>
    `${purgedCacheDirectoryUri().replace(/\/+$/, "")}/${COMPOSER_ATTACHMENT_DIRECTORY}`,
  hold: holdWhileInUse,
});

let legacySealed: Promise<void> | undefined;

/** Where earlier 0.2 builds kept attachment files, as plaintext. */
function legacyFolder() {
  const { Directory, Paths } = fileSystem();
  return new Directory(Paths.document, COMPOSER_ATTACHMENT_DIRECTORY);
}

/**
 * Earlier 0.2 builds kept attachment files as plaintext in Documents. Each one is sealed, then
 * deleted; drafts keep their URIs, which name the same sealed file. Once per launch; a file that
 * fails stays for the next launch.
 */
export function sealLegacyComposerAttachments(): Promise<void> {
  legacySealed ??= (async () => {
    // Never rejects: reads and deletes of attachments wait on it.
    try {
      const folder = legacyFolder();
      if (!folder.exists) return;
      for (const entry of folder.list()) {
        if (ownedComposerAttachmentName(entry.uri) === null) continue;
        try {
          await composerAttachmentVault.seal(entry.uri);
          entry.delete();
        } catch (error) {
          console.warn("[composer-attachments] could not seal an earlier attachment file", error);
        }
      }
      if (folder.list().length === 0) folder.delete();
    } catch (error) {
      console.warn("[composer-attachments] could not go through earlier attachment files", error);
    }
  })();
  return legacySealed;
}

/** The app's composer attachment store: sealed by the vault, read from held working copies. */
export const composerAttachmentVaultStore: ComposerAttachmentStore = {
  directory: () => ({ root: purgedCacheDirectoryUri(), name: COMPOSER_ATTACHMENT_DIRECTORY }),
  seal: async (uri) => {
    // A copy keeps its source's protection class; the working copy takes the folder's `complete`.
    protectPurgedFile(uri);
    await composerAttachmentVault.seal(uri);
  },
  acquire: async (uri) => {
    const working = composerAttachmentVault.workingUri(uri);
    if (working === null) return null;
    // Held before it is written, so a purge cannot remove it before the caller reads it.
    const release = holdWhileInUse(working);
    try {
      await sealLegacyComposerAttachments();
      // Writing it again needs the purged cache directory, protected `complete`, to be writable.
      await waitForProtectedData();
      const ready = await composerAttachmentVault.ensure(uri);
      if (ready === null) {
        release();
        return null;
      }
      return { uri: ready, release };
    } catch (error) {
      release();
      throw error;
    }
  },
  remove: async (uri) => {
    await sealLegacyComposerAttachments();
    await composerAttachmentVault.remove(uri);
    // An earlier build's plaintext copy that could not be sealed goes too.
    const name = ownedComposerAttachmentName(uri);
    if (name !== null)
      removeFile(`${legacyFolder().uri.replace(/\/+$/, "")}/${encodeURIComponent(name)}`);
  },
};
