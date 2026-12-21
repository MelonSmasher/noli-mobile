import { describe, expect, it, vi } from "@effect/vitest";
import type { SharePayload } from "expo-sharing";

import type { IncomingShareDraft } from "./incoming-share-model";
import { IncomingShareInbox, type IncomingShareInboxDependencies } from "./incoming-share-inbox";

const PAYLOAD: SharePayload = {
  shareType: "text",
  mimeType: "text/plain",
  value: "Fix this",
};

function draft(id: string, createdAt = "2026-07-16T08:00:00.000Z"): IncomingShareDraft {
  return {
    schemaVersion: 1,
    id,
    createdAt,
    text: PAYLOAD.value,
    attachments: [],
    warnings: [],
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function createHarness(overrides: Partial<IncomingShareInboxDependencies> = {}) {
  const persisted = new Map<string, IncomingShareDraft>();
  let payloads: ReadonlyArray<SharePayload> = [PAYLOAD];
  const dependencies: IncomingShareInboxDependencies = {
    loadDrafts: async () => [...persisted.values()],
    writeDraft: async (value) => {
      persisted.set(value.id, value);
    },
    removeDraft: async (shareId) => {
      persisted.delete(shareId);
    },
    getPayloads: () => payloads,
    clearPayloads: () => {
      payloads = [];
    },
    buildDraft: async ({ id, createdAt }) => ({
      draft: draft(id, createdAt),
      cleanup: async () => undefined,
    }),
    idForPayloads: async () => "share-stable",
    now: () => "2026-07-16T08:00:00.000Z",
    ...overrides,
  };
  return { inbox: new IncomingShareInbox(dependencies), persisted };
}

describe("IncomingShareInbox", () => {
  it("clears what an earlier process left once, at the first read with nothing pending", async () => {
    const clearStaleNativeFiles = vi.fn(async () => undefined);
    const { inbox } = createHarness({ getPayloads: () => [], clearStaleNativeFiles });
    await inbox.refresh({ ingestNative: false });
    expect(clearStaleNativeFiles).not.toHaveBeenCalled();
    await inbox.refresh({ ingestNative: true });
    await inbox.refresh({ ingestNative: true });
    expect(clearStaleNativeFiles).toHaveBeenCalledTimes(1);
  });

  it("holds the next refresh until the clear finishes, and doesn't clear again", async () => {
    const clearing = deferred();
    const clearStaleNativeFiles = vi.fn(() => clearing.promise);
    let payloads: ReadonlyArray<SharePayload> = [];
    const { inbox, persisted } = createHarness({
      getPayloads: () => payloads,
      clearStaleNativeFiles,
    });
    const first = inbox.refresh({ ingestNative: true });
    await vi.waitFor(() => expect(clearStaleNativeFiles).toHaveBeenCalledTimes(1));
    // A share lands while the clear is still running; its refresh must not read past the clear.
    payloads = [PAYLOAD];
    let secondSettled = false;
    const second = inbox.refresh({ ingestNative: true }).then((drafts) => {
      secondSettled = true;
      return drafts;
    });
    // Enough turns for an unheld refresh to read, build and persist the share.
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(persisted.size).toBe(0);

    clearing.resolve();
    await first;
    await expect(second).resolves.toEqual([draft("share-stable")]);
    expect(clearStaleNativeFiles).toHaveBeenCalledTimes(1);
  });

  it("leaves the native handoff alone while it clears, so a share arriving then is kept", async () => {
    let payloads: ReadonlyArray<SharePayload> = [];
    const clearPayloads = vi.fn();
    const { inbox, persisted } = createHarness({
      getPayloads: () => payloads,
      clearPayloads: () => {
        clearPayloads();
        payloads = [];
      },
      clearStaleNativeFiles: async () => {
        payloads = [PAYLOAD];
      },
    });
    await inbox.refresh({ ingestNative: true });
    expect(clearPayloads).not.toHaveBeenCalled();
    await inbox.refresh({ ingestNative: true });
    expect([...persisted.keys()]).toEqual(["share-stable"]);
  });

  it("leaves a pending handoff's files alone at start", async () => {
    const clearStaleNativeFiles = vi.fn(async () => undefined);
    const { inbox } = createHarness({ clearStaleNativeFiles });
    await inbox.refresh({ ingestNative: true });
    expect(clearStaleNativeFiles).not.toHaveBeenCalled();
  });

  it("coalesces a replay of an already-persisted native handoff", async () => {
    const buildDraft = vi.fn(async ({ id, createdAt }) => ({
      draft: draft(id, createdAt),
      cleanup: async () => undefined,
    }));
    const cleanupReplayedPayloads = vi.fn(async () => undefined);
    const { inbox, persisted } = createHarness({ buildDraft, cleanupReplayedPayloads });
    persisted.set("share-stable", draft("share-stable"));

    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect(buildDraft).not.toHaveBeenCalled();
    expect(cleanupReplayedPayloads).toHaveBeenCalledWith([PAYLOAD]);

    await expect(inbox.consume("share-stable")).resolves.toEqual([]);
    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([]);
    expect(buildDraft).not.toHaveBeenCalled();
  });

  it("keeps the native handoff available when persistence fails and acknowledges it after retry", async () => {
    let failWrite = true;
    const { inbox, persisted } = createHarness({
      writeDraft: async (value) => {
        if (failWrite) throw new Error("disk busy");
        persisted.set(value.id, value);
      },
    });

    await expect(inbox.refresh({ ingestNative: true })).rejects.toThrow("disk busy");
    expect(persisted.size).toBe(0);

    failWrite = false;
    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect([...persisted.values()]).toEqual([draft("share-stable")]);

    await expect(inbox.consume("share-stable")).resolves.toEqual([]);
    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([]);
  });

  it("keeps the persisted share when native payload acknowledgement throws", async () => {
    const clearError = new Error("clear failed");
    const onClearError = vi.fn();
    const { inbox, persisted } = createHarness({
      clearPayloads: () => {
        throw clearError;
      },
      onClearError,
    });

    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect([...persisted.values()]).toEqual([draft("share-stable")]);
    expect(onClearError).toHaveBeenCalledWith(clearError);
  });

  it("reads the stored drafts again only for a native handoff or after a failure", async () => {
    let failLoad = false;
    const loadDrafts = vi.fn(async () => {
      if (failLoad) throw new Error("disk busy");
      return [draft("share-stable")];
    });
    const { inbox } = createHarness({ loadDrafts, getPayloads: () => [] });

    await inbox.refresh({ ingestNative: true });
    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect(loadDrafts).toHaveBeenCalledTimes(1);

    failLoad = true;
    await expect(inbox.consume("share-stable")).rejects.toThrow("disk busy");
    failLoad = false;
    await inbox.refresh({ ingestNative: true });
    expect(loadDrafts).toHaveBeenCalledTimes(3);
  });

  it("serializes concurrent refreshes so one native payload creates one inbox item", async () => {
    const building = deferred();
    const buildDraft = vi.fn(async ({ id, createdAt }) => {
      await building.promise;
      return { draft: draft(id, createdAt), cleanup: async () => undefined };
    });
    const { inbox } = createHarness({ buildDraft });

    const first = inbox.refresh({ ingestNative: true });
    const second = inbox.refresh({ ingestNative: true });
    building.resolve();

    await expect(Promise.all([first, second])).resolves.toEqual([
      [draft("share-stable")],
      [draft("share-stable")],
    ]);
    expect(buildDraft).toHaveBeenCalledTimes(1);
  });

  it("consumes only the addressed share when another share has identical content", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-first", draft("share-first", "2026-07-16T07:59:00.000Z"));
    persisted.set("share-second", draft("share-second"));

    await expect(inbox.refresh({ ingestNative: false })).resolves.toEqual([
      draft("share-second"),
      draft("share-first", "2026-07-16T07:59:00.000Z"),
    ]);
    await expect(inbox.consume("share-second")).resolves.toEqual([
      draft("share-first", "2026-07-16T07:59:00.000Z"),
    ]);
    expect([...persisted.values()]).toEqual([draft("share-first", "2026-07-16T07:59:00.000Z")]);
  });

  it("durably reserves a share for one project before draft import", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-stable", draft("share-stable"));
    const destination = { environmentId: "environment-1", projectId: "project-1" };

    await expect(inbox.reserve("share-stable", destination)).resolves.toEqual([
      { ...draft("share-stable"), destination },
    ]);
    expect(persisted.get("share-stable")?.destination).toEqual(destination);
    await expect(inbox.reserve("share-stable", destination)).resolves.toEqual([
      { ...draft("share-stable"), destination },
    ]);
  });
});
