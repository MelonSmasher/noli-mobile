import { afterEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import {
  memoryDocuments,
  setProtectedDocumentsForTests,
} from "../../persistence/protected-documents";
import {
  loadIncomingShareDrafts,
  removeIncomingShareDraft,
  writeIncomingShareDraft,
} from "./incoming-share-storage";

const VALID_DRAFT = {
  schemaVersion: 1,
  id: "share-valid",
  createdAt: "2026-08-28T12:00:00.000Z",
  text: "Review this file",
  attachments: [],
  warnings: [],
} as const;

let documents = memoryDocuments();

afterEach(() => {
  documents = memoryDocuments();
  setProtectedDocumentsForTests(undefined);
  vi.restoreAllMocks();
});

function useDocuments() {
  setProtectedDocumentsForTests(documents);
}

describe("incoming share storage", () => {
  it("keeps each share as an encrypted document, replaced whole and removed whole", async () => {
    useDocuments();
    await writeIncomingShareDraft(VALID_DRAFT);
    await expect(loadIncomingShareDrafts()).resolves.toEqual([VALID_DRAFT]);
    expect([...documents.entries.keys()]).toEqual(["incoming-shares/share-valid.json"]);

    const updated = { ...VALID_DRAFT, text: "Updated" };
    await writeIncomingShareDraft(updated);
    await expect(loadIncomingShareDrafts()).resolves.toEqual([updated]);

    await removeIncomingShareDraft(VALID_DRAFT.id);
    await expect(loadIncomingShareDrafts()).resolves.toEqual([]);
  });

  it("lists the newest share first and skips an unreadable one unless asked to be strict", async () => {
    useDocuments();
    const older = { ...VALID_DRAFT, id: "share-older", createdAt: "2026-08-27T12:00:00.000Z" };
    await writeIncomingShareDraft(older);
    await writeIncomingShareDraft(VALID_DRAFT);
    documents.entries.set("incoming-shares/share-broken.json", "{");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(loadIncomingShareDrafts()).resolves.toEqual([VALID_DRAFT, older]);
    expect(warn).toHaveBeenCalledOnce();
    await expect(loadIncomingShareDrafts({ strict: true })).rejects.toMatchObject({
      _tag: "IncomingShareStorageError",
      operation: "load",
    });
  });

  it("reports a failed write with its share", async () => {
    setProtectedDocumentsForTests({
      ...documents,
      write: async () => {
        throw new Error("database locked");
      },
    });
    await expect(writeIncomingShareDraft(VALID_DRAFT)).rejects.toMatchObject({
      _tag: "IncomingShareStorageError",
      operation: "write",
      shareId: VALID_DRAFT.id,
    });
  });
});
