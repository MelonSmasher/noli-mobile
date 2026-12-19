import { describe, expect, it } from "vite-plus/test";

import { makeComposerAttachmentVault, sealedAttachmentName } from "./composerAttachmentVault";

const UUID = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const WORKING = "file:///cache/noli-cache/noli-composer-attachments";
const OWNED = `${WORKING}/${UUID}-report.pdf`;

function harness() {
  const files = new Map<string, Uint8Array>();
  const sealed = new Map<string, Uint8Array>();
  let reads = 0;
  const vault = makeComposerAttachmentVault({
    files: {
      exists: (uri) => files.has(uri),
      readChunks: async (uri, onChunk) => {
        const bytes = files.get(uri)!;
        for (let offset = 0; offset < Math.max(bytes.length, 1); offset += 2) {
          await onChunk(bytes.slice(offset, offset + 2));
        }
      },
      writeBytes: async (uri, bytes) => void files.set(uri, bytes),
      remove: (uri) => void files.delete(uri),
    },
    seal: {
      sealedWrite: async (name, bytes, append) => {
        const before = append ? (sealed.get(name) ?? new Uint8Array()) : new Uint8Array();
        sealed.set(name, new Uint8Array([...before, ...bytes]));
      },
      sealedRead: async (name) => {
        reads += 1;
        const bytes = sealed.get(name);
        if (!bytes) throw new Error("ERR_SEALED_FILE_IO");
        return bytes;
      },
      removeSealed: (name) => void sealed.delete(name),
    },
    workingDirectoryUri: () => WORKING,
  });
  return { vault, files, sealed, reads: () => reads };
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
    expect(test.reads()).toBe(1);
    expect([...test.files.get(OWNED)!]).toEqual([1, 2, 3, 4, 5]);
    await expect(test.vault.ensure(OWNED)).resolves.toBe(OWNED);
    expect(test.reads()).toBe(1);

    test.vault.remove(OWNED);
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
    test.vault.remove("file:///picker/IMG_0001.HEIC");
  });

  it("seals an empty file", async () => {
    const test = harness();
    test.files.set(OWNED, new Uint8Array());
    await test.vault.seal(OWNED);
    expect(test.sealed.get(UUID)!.length).toBe(0);
  });
});
