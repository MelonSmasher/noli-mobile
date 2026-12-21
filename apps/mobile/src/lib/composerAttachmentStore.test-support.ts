import {
  COMPOSER_ATTACHMENT_DIRECTORY,
  resolveOwnedComposerAttachmentFileUri,
} from "./composerAttachmentFiles";
import {
  setComposerAttachmentStoreForTests,
  type ComposerAttachmentStore,
} from "./composerAttachmentStore";

/**
 * Attachment files kept as plain files in the (mocked) documents folder, as before they were
 * sealed: nothing is sealed, a file this app owns is read where it is, after an iOS container
 * move too, and deleted with expo-file-system. For tests of the code around the store.
 */
export function installFolderComposerAttachmentStoreForTests(
  documentUri: () => string,
): ComposerAttachmentStore {
  const owned = (uri: string) => resolveOwnedComposerAttachmentFileUri(uri, documentUri());
  const store: ComposerAttachmentStore = {
    directory: () => ({ root: documentUri(), name: COMPOSER_ATTACHMENT_DIRECTORY }),
    seal: async () => {},
    acquire: async (uri) => {
      const resolved = owned(uri);
      return resolved === null ? null : { uri: resolved, release: () => {} };
    },
    remove: async (uri) => {
      const resolved = owned(uri);
      if (resolved === null) return;
      const { File } = await import("expo-file-system");
      const file = new File(resolved);
      if (file.exists) file.delete();
    },
  };
  setComposerAttachmentStoreForTests(store);
  return store;
}
