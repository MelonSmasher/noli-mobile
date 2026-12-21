import {
  COMPOSER_ATTACHMENT_DIRECTORY,
  ownedComposerAttachmentName,
} from "./composerAttachmentFiles";

/**
 * Composer attachment files, sealed (section 9.3 of .noli-port/PORT-PLAN.md): the lasting copy is a
 * vault-sealed file named by the attachment's uuid, and the plaintext the app reads is a working
 * copy in the purged cache directory, written again from the sealed one after a purge.
 */
export interface AttachmentFiles {
  readonly exists: (uri: string) => boolean;
  /** Moves `from` to `to`, replacing what is there. */
  readonly move: (from: string, to: string) => void;
  readonly remove: (uri: string) => void;
}

export interface AttachmentSeal {
  /**
   * Seals the whole file at `from` into the sealed file `name`, natively and one record at a time;
   * published only once complete, so a failure leaves no shorter file.
   */
  readonly sealedWriteFile: (name: string, from: string) => Promise<void>;
  /** Decrypts the sealed file `name` into the file at `to`, creating or replacing it. */
  readonly sealedRestore: (name: string, to: string) => Promise<void>;
  readonly removeSealed: (name: string) => void;
}

const UUID_PREFIX = /^([a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})-/i;

/** The sealed file's name for a generated attachment name: its uuid, a plain name. */
export function sealedAttachmentName(name: string): string | null {
  return UUID_PREFIX.exec(name)?.[1]?.toLowerCase() ?? null;
}

export function makeComposerAttachmentVault(dependencies: {
  readonly files: AttachmentFiles;
  readonly seal: AttachmentSeal;
  /** The working copies' folder, in the purged cache directory. */
  readonly workingDirectoryUri: () => string;
  /** Keeps a file through purges until the returned release is called. */
  readonly hold?: (uri: string) => () => void;
}) {
  const { files, seal } = dependencies;
  const hold = dependencies.hold ?? (() => () => {});
  const directory = () => dependencies.workingDirectoryUri().replace(/\/+$/, "");
  const workingUri = (name: string) => `${directory()}/${encodeURIComponent(name)}`;
  const restoring = new Map<string, Promise<string>>();
  let restores = 0;

  function sealedNameOf(uri: string): { readonly name: string; readonly sealed: string } | null {
    const name = ownedComposerAttachmentName(uri);
    const sealed = name === null ? null : sealedAttachmentName(name);
    return name === null || sealed === null ? null : { name, sealed };
  }

  /**
   * Decrypts into a held file beside the working copy and moves it in only once it is whole. Its
   * name is short whatever the attachment's, within the 255-byte name limit.
   */
  async function restore(sealed: string, target: string): Promise<string> {
    restores += 1;
    const partial = `${directory()}/.restoring-${sealed}-${restores}`;
    const release = hold(partial);
    try {
      await seal.sealedRestore(sealed, partial);
      files.move(partial, target);
      return target;
    } catch (error) {
      if (files.exists(partial)) files.remove(partial);
      throw error;
    } finally {
      release();
    }
  }

  return {
    /** Where new working copies go: in the purged cache directory. */
    workingDirectoryUri: directory,

    /** Seals the file at `uri`, an attachment file this app owns. */
    async seal(uri: string): Promise<void> {
      const owned = sealedNameOf(uri);
      if (owned === null) throw new Error("Not an attachment file this app owns.");
      await seal.sealedWriteFile(owned.sealed, uri);
    },

    /**
     * The working copy of an attachment this app owns, written from its sealed file when a purge
     * removed it; null for any other URI (a picked file, a URL). A restore in progress is joined,
     * never read half-written.
     */
    ensure(uri: string): Promise<string | null> {
      const owned = sealedNameOf(uri);
      if (owned === null) return Promise.resolve(null);
      const target = workingUri(owned.name);
      const running = restoring.get(target);
      if (running) return running;
      if (files.exists(target)) return Promise.resolve(target);
      const next = restore(owned.sealed, target).finally(() => restoring.delete(target));
      restoring.set(target, next);
      return next;
    },

    /**
     * Deletes an attachment this app owns: its working copy and its sealed file, after any
     * restore of it in progress, so the restore cannot write it back.
     */
    async remove(uri: string): Promise<void> {
      const owned = sealedNameOf(uri);
      if (owned === null) return;
      const target = workingUri(owned.name);
      await restoring.get(target)?.catch(() => {});
      if (files.exists(target)) files.remove(target);
      seal.removeSealed(owned.sealed);
      seal.removeSealed(`${owned.sealed}.sealing`);
    },

    /** The current working copy's URI for an owned attachment, written or not; null otherwise. */
    workingUri(uri: string): string | null {
      const owned = sealedNameOf(uri);
      return owned === null ? null : workingUri(owned.name);
    },
  };
}

export type ComposerAttachmentVault = ReturnType<typeof makeComposerAttachmentVault>;

export { COMPOSER_ATTACHMENT_DIRECTORY };
