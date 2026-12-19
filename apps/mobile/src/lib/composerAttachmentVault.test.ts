import { describe, expect, it } from "vite-plus/test";

import { makeComposerAttachmentVault, sealedAttachmentName } from "./composerAttachmentVault";

const UUID = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const WORKING = "file:///cache/noli-cache/noli-composer-attachments";
const OWNED = `${WORKING}/${UUID}-report.pdf`;

function harness() {
  const files = new Map<string, Uint8Array>();
  const sealed = new Map<string, Uint8Array>();
  const held = new Set<string>();
  let restores = 0;
  let restoreGate: Promise<void> = Promise.resolve();
  const vault = makeComposerAttachmentVault({
    files: {
      exists: (uri) => files.has(uri),
      move: (from, to) => {
        files.set(to, files.get(from)!);
        files.delete(from);
      },
      remove: (uri) => void files.delete(uri),
    },
    seal: {
      sealedWriteFile: async (name, from) => {
        const bytes = files.get(from);
        if (!bytes) throw new Error("ENOENT");
        sealed.set(name, new Uint8Array(bytes));
      },
      sealedRestore: async (name, to) => {
        restores += 1;
        const bytes = sealed.get(name);
        // Native code creates the file before it has written every record.
        files.set(to, new Uint8Array());
        await restoreGate;
        if (!bytes) throw new Error("ERR_SEALED_FILE_IO");
        files.set(to, bytes);
      },
      removeSealed: (name) => void sealed.delete(name),
    },
    workingDirectoryUri: () => WORKING,
    hold: (uri) => {
      held.add(uri);
      return () => held.delete(uri);
    },
  });
  return {
    vault,
    files,
    sealed,
    held,
    restores: () => restores,
    pauseRestores: () => {
      let resume!: () => void;
      restoreGate = new Promise((resolve) => (resume = resolve));
      return resume;
    },
  };
}

describe("sealed composer attachments", () => {
  it("names a sealed file by the attachment's uuid only", () => {
    expect(sealedAttachmentName(`${UUID.toUpperCase()}-My file (1).pdf`)).toBe(UUID);
    expect(sealedAttachmentName("report.pdf")).toBeNull();
  });

  it("seals a working copy, writes it again after a purge, and deletes both", async () => {
    const test = harness();
    test.files.set(OWNED, new Uint8Array([1, 2, 3, 4, 5]));
    await test.vault.seal(OWNED);
    expect([...test.sealed.get(UUID)!]).toEqual([1, 2, 3, 4, 5]);

    // A purge removes the plaintext; the next read writes it again from the sealed file.
    test.files.clear();
    const [first, second] = await Promise.all([test.vault.ensure(OWNED), test.vault.ensure(OWNED)]);
    expect(first).toBe(OWNED);
    expect(second).toBe(OWNED);
    expect(test.restores()).toBe(1);
    expect([...test.files.get(OWNED)!]).toEqual([1, 2, 3, 4, 5]);
    await expect(test.vault.ensure(OWNED)).resolves.toBe(OWNED);
    expect(test.restores()).toBe(1);

    await test.vault.remove(OWNED);
    expect(test.files.size).toBe(0);
    expect(test.sealed.size).toBe(0);
  });

  it("resolves an attachment saved under an older container to today's working copy", async () => {
    const test = harness();
    const older = `file:///var/mobile/Containers/Data/Application/OLD/Documents/noli-composer-attachments/${UUID}-a.png`;
    test.sealed.set(UUID, new Uint8Array([9]));
    await expect(test.vault.ensure(older)).resolves.toBe(`${WORKING}/${UUID}-a.png`);
  });

  it("leaves a file the app does not own alone", async () => {
    const test = harness();
    await expect(test.vault.ensure("file:///picker/IMG_0001.HEIC")).resolves.toBeNull();
    await expect(test.vault.seal("file:///picker/IMG_0001.HEIC")).rejects.toThrow();
    await test.vault.remove("file:///picker/IMG_0001.HEIC");
  });

  it("seals an empty file", async () => {
    const test = harness();
    test.files.set(OWNED, new Uint8Array());
    await test.vault.seal(OWNED);
    expect(test.sealed.get(UUID)!.length).toBe(0);
  });

  it("never hands out a working copy still being restored, and holds it while it is", async () => {
    const test = harness();
    test.sealed.set(UUID, new Uint8Array([7, 7, 7]));
    const resume = test.pauseRestores();
    const first = test.vault.ensure(OWNED);
    await Promise.resolve();
    // The native restore has created its file, not yet filled it: a second reader joins.
    const second = test.vault.ensure(OWNED);
    expect(test.files.has(OWNED)).toBe(false);
    expect(test.held.size).toBe(1);
    resume();
    await expect(Promise.all([first, second])).resolves.toEqual([OWNED, OWNED]);
    expect([...test.files.get(OWNED)!]).toEqual([7, 7, 7]);
    expect(test.restores()).toBe(1);
    expect(test.held.size).toBe(0);
  });

  it("leaves nothing behind when a restore fails, and tries again next time", async () => {
    const test = harness();
    await expect(test.vault.ensure(OWNED)).rejects.toThrow("ERR_SEALED_FILE_IO");
    expect(test.files.size).toBe(0);
    test.sealed.set(UUID, new Uint8Array([1]));
    await expect(test.vault.ensure(OWNED)).resolves.toBe(OWNED);
  });

  it("deletes only after a restore in progress, so it cannot write the file back", async () => {
    const test = harness();
    test.sealed.set(UUID, new Uint8Array([3]));
    const resume = test.pauseRestores();
    const restoring = test.vault.ensure(OWNED);
    const removing = test.vault.remove(OWNED);
    resume();
    await Promise.all([restoring, removing]);
    expect(test.files.size).toBe(0);
    expect(test.sealed.size).toBe(0);
  });

  it("restores an attachment whose name takes the whole 255 bytes, through a short partial name", async () => {
    const test = harness();
    const name = `${UUID}-${"a".repeat(255 - UUID.length - 1)}`;
    const owned = `${WORKING}/${name}`;
    test.sealed.set(UUID, new Uint8Array([4]));
    const resume = test.pauseRestores();
    const restoring = test.vault.ensure(owned);
    await Promise.resolve();
    const [partial] = [...test.held];
    expect(partial!.slice(partial!.lastIndexOf("/") + 1).length).toBeLessThan(100);
    resume();
    await expect(restoring).resolves.toBe(owned);
  });
});
