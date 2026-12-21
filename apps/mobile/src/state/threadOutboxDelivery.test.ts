import {
  acknowledgedThreadMessagesAtom,
  pruneCaughtUpAcknowledgedThreadMessages,
} from "./acknowledged-thread-messages";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { EnvironmentRpcUnavailableError } from "@noli/client-runtime/rpc";
import * as TestClock from "effect/testing/TestClock";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@noli/contracts";
import { describe, expect, it } from "@effect/vitest";
import { afterEach, beforeEach, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canOperate: true,
  threadLinkMetadata: {} as Record<string, { readonly title: string; readonly projectId: null }>,
  threadState: null as unknown as import("effect/reactivity").Atom.Writable<{
    readonly data: import("effect/Option").Option<{
      readonly messages: ReadonlyArray<{ readonly id: string }>;
    }>;
    readonly sequence: number;
  }>,
  manager: null as unknown as ReturnType<
    typeof import("./thread-outbox-manager").createThreadOutboxManager
  >,
  removePersistedFile: vi.fn(async () => undefined),
  removeOutboxMessage: vi.fn(async (_message: QueuedThreadMessage) => undefined),
  prepareTurnAttachments: vi.fn<typeof import("../lib/attachmentUpload").prepareTurnAttachments>(),
  draftFile: (() => {
    let document = "";
    let writeError: Error | null = null;
    return {
      setDocument(value: unknown) {
        document = JSON.stringify(value);
      },
      setWriteError(error: Error | null) {
        writeError = error;
      },
      documents: {
        read: async () => document || null,
        write: async (_name: string, value: string) => {
          if (writeError) throw writeError;
          document = value;
        },
        remove: async () => {},
        list: async () => [],
        readSync: () => null,
        writeSync: () => {},
      },
      Directory: class {
        create() {}
      },
      File: class {
        exists = true;
        parentDirectory = null;

        create() {}

        moveSync() {}

        async text() {
          return document;
        }

        write(value: string) {
          if (writeError) {
            throw writeError;
          }
          document = value;
        }
      },
    };
  })(),
}));

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));

vi.mock("expo-file-system", () => ({
  Directory: harness.draftFile.Directory,
  File: harness.draftFile.File,
  Paths: { document: "/documents" },
}));

vi.mock("../lib/composerImages", () => ({
  removePersistedComposerAttachmentFile: harness.removePersistedFile,
}));

vi.mock("../lib/uuid", () => ({
  uuidv4: () => "00000000-0000-4000-8000-000000000000",
  randomHex: () => "abcd",
}));

vi.mock("../lib/attachmentUpload", () => ({
  prepareTurnAttachments: harness.prepareTurnAttachments,
}));
vi.mock("./composer-attachment-uploads", () => ({ uploadComposerAttachmentShared: vi.fn() }));

vi.mock("./projects", () => ({ environmentProjects: {} }));

vi.mock("./workspace", () => ({ workspaceConnections: {} }));

vi.mock("./server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { serverEnvironment: { configValueAtom: Atom.family(() => Atom.make(null)) } };
});

vi.mock("./git", () => ({ gitEnvironment: {} }));

vi.mock("./orchestration", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    orchestrationEnvironment: {
      threadLinkMetadata: () => Atom.make(() => AsyncResult.success(harness.threadLinkMetadata)),
    },
  };
});

vi.mock("./threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  harness.threadState = Atom.make({
    data: Option.none<{ readonly messages: ReadonlyArray<{ readonly id: string }> }>(),
    sequence: 0,
  }).pipe(Atom.keepAlive);
  return {
    threadEnvironment: {},
    environmentThreadDetails: { stateAtom: () => harness.threadState },
  };
});

vi.mock("./session", () => ({
  environmentSession: {},
  readEnvironmentScope: () => harness.canOperate,
  sessionHasScope: () => harness.canOperate,
}));

vi.mock("./use-thread-outbox", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    editingQueuedMessageIdsAtom: Atom.make<Record<string, boolean>>({}).pipe(Atom.keepAlive),
    dispatchingQueuedMessageIdsAtom: Atom.make({}).pipe(Atom.keepAlive),
    retryingQueuedMessageIdsAtom: Atom.make({}).pipe(Atom.keepAlive),
    threadOutboxShellStatusesAtom: Atom.make(new Map()),
  };
});

vi.mock("./thread-outbox", async () => {
  const { createThreadOutboxManager } = await import("./thread-outbox-manager");
  const { appAtomRegistry } = await import("./atom-registry");
  harness.manager = createThreadOutboxManager({
    registry: appAtomRegistry,
    storage: {
      load: async () => ({ messages: [], errors: [] }),
      write: async () => undefined,
      remove: (message) => harness.removeOutboxMessage(message),
    },
  });
  const manager = harness.manager;
  return {
    threadOutboxManager: manager,
    flushThreadOutbox: async () => undefined,
    confirmThreadOutboxMessageQueued: (message: never) => manager.confirmQueued(message),
    updateThreadOutboxMessage: (message: never, expectedRevision?: number) =>
      manager.update(message, expectedRevision),
    threadOutboxRevision: (messageId: never) => manager.revisionOf(messageId),
  };
});

import * as Option from "effect/Option";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { pendingThreadCreationOutcomesAtom } from "./pending-thread-creation";
import { threadComposerErrorsAtom } from "./thread-composer-error";
import type { QueuedThreadMessage } from "./thread-outbox-model";
import * as composerDrafts from "./use-composer-drafts";
import { setProtectedDocumentsForTests } from "../persistence/protected-documents";
import { recoverFailedThreadDraft } from "./recover-failed-thread-draft";
import { editingQueuedMessageIdsAtom } from "./use-thread-outbox";
import type { grantQueuedThreadReferences } from "./thread-reference-grants";
import {
  completeQueuedMessageDelivery,
  forgetGrantsAfter,
  grantReferencesFor,
  prepareQueuedMessageAttachments,
  REFERENCE_GRANT_REUSE_MS,
  restoreRejectedQueuedMessage,
} from "./threadOutboxDelivery";

function queuedMessage(input: {
  readonly messageId: string;
  readonly text: string;
  readonly fileUri?: string;
}): QueuedThreadMessage {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    threadId: ThreadId.make("thread-1"),
    messageId: MessageId.make(input.messageId),
    commandId: CommandId.make(`command-${input.messageId}`),
    text: input.text,
    attachments: input.fileUri
      ? [
          {
            id: `file-${input.messageId}`,
            type: "file",
            name: "report.pdf",
            mimeType: "application/pdf",
            sizeBytes: 42,
            fileUri: input.fileUri,
          },
        ]
      : [],
    createdAt: "2026-08-24T12:00:00.000Z",
  };
}

function remainingMessages(): ReadonlyArray<QueuedThreadMessage> {
  return Object.values(appAtomRegistry.get(harness.manager.queuedMessagesByThreadKeyAtom)).flat();
}

beforeEach(() => {
  appAtomRegistry.set(acknowledgedThreadMessagesAtom, []);
  appAtomRegistry.set(harness.threadState, { data: Option.none(), sequence: 0 });
  harness.canOperate = true;
  harness.draftFile.setDocument({ schemaVersion: 1, drafts: {} });
});

afterEach(() => {
  appAtomRegistry.set(harness.manager.queuedMessagesByThreadKeyAtom, {});
  appAtomRegistry.set(composerDrafts.composerDraftsAtom, {});
  appAtomRegistry.set(composerDrafts.composerCloudDraftsAtom, { accountId: null, signedOut: {} });
  appAtomRegistry.set(editingQueuedMessageIdsAtom, {});
  appAtomRegistry.set(pendingThreadCreationOutcomesAtom, {});
  appAtomRegistry.set(threadComposerErrorsAtom, {});
  harness.draftFile.setWriteError(null);
  harness.removePersistedFile.mockClear();
  harness.removeOutboxMessage.mockClear();
  harness.prepareTurnAttachments.mockReset();
});

setProtectedDocumentsForTests(harness.draftFile.documents);

describe("thread outbox attachment preparation", () => {
  it.effect("uses the known next revision after persisting uploaded references", () =>
    Effect.gen(function* () {
      const message = queuedMessage({
        messageId: "message-new-upload-revision",
        text: "upload this file",
        fileUri: "file:///documents/noli-composer-attachments/new.pdf",
      });
      const uploadedAttachments = message.attachments.map((attachment) =>
        attachment.type === "file"
          ? {
              ...attachment,
              uploadedAttachmentId: "pending-new-upload",
              uploadEnvironmentId: message.environmentId,
            }
          : attachment,
      );
      harness.prepareTurnAttachments.mockImplementationOnce((input) =>
        Effect.gen(function* () {
          expect(yield* input.persistUploadedReferences!(uploadedAttachments)).toBe("persisted");
          return {
            status: "ready",
            attachments: [],
            draftAttachments: uploadedAttachments,
            pendingAttachmentIds: ["pending-new-upload"],
          } as const;
        }),
      );
      yield* Effect.promise(() => harness.manager.enqueue(message));
      const revision = harness.manager.revisionOf(message.messageId);

      const result = yield* prepareQueuedMessageAttachments(message);

      expect(result).toMatchObject({
        status: "ready",
        persistedMessage: { attachments: uploadedAttachments },
        deliveryRevision: revision + 1,
      });
      expect(harness.manager.revisionOf(message.messageId)).toBe(revision + 1);
    }),
  );

  it.effect("does not prepare a payload that was already replaced", () =>
    Effect.gen(function* () {
      const message = queuedMessage({ messageId: "message-stale-before-upload", text: "old" });
      yield* Effect.promise(() => harness.manager.enqueue(message));
      const edited = { ...message, text: "new" };
      yield* Effect.promise(() => harness.manager.update(edited));

      expect(yield* prepareQueuedMessageAttachments(message)).toEqual({
        status: "abandoned",
      });
      expect(harness.prepareTurnAttachments).not.toHaveBeenCalled();
      expect(remainingMessages()).toEqual([edited]);
    }),
  );
});

describe("thread outbox drain delivery cleanup", () => {
  it.effect(
    "drops an acknowledged row once the open thread catches up, so a reload cannot resurrect it",
    () =>
      Effect.gen(function* () {
        const message = queuedMessage({ messageId: "paged-out-later", text: "Delivered" });
        yield* Effect.promise(() => harness.manager.enqueue(message));
        yield* completeQueuedMessageDelivery(
          message,
          harness.manager.revisionOf(message.messageId),
          7,
        );

        pruneCaughtUpAcknowledgedThreadMessages(
          scopedThreadKey(message.environmentId, message.threadId),
          {
            sequence: 6,
            messages: [],
          },
        );
        expect(appAtomRegistry.get(acknowledgedThreadMessagesAtom)).toEqual([
          { ...message, sequence: 7 },
        ]);

        pruneCaughtUpAcknowledgedThreadMessages(
          scopedThreadKey(message.environmentId, message.threadId),
          {
            sequence: 7,
            messages: [],
          },
        );
        expect(appAtomRegistry.get(acknowledgedThreadMessagesAtom)).toEqual([]);
      }),
  );

  it.effect(
    "keeps an edited message and its files when delivery cleanup loses the revision race",
    () =>
      Effect.gen(function* () {
        const message = queuedMessage({
          messageId: "message-edited",
          text: "original",
          fileUri: "file:///documents/noli-composer-attachments/report.pdf",
        });
        yield* Effect.promise(() => harness.manager.enqueue(message));
        const deliveryRevision = harness.manager.revisionOf(message.messageId);
        const edited = { ...message, text: "edited while the turn delivered" };
        yield* Effect.promise(() => harness.manager.update(edited));

        expect(yield* completeQueuedMessageDelivery(message, deliveryRevision, undefined)).toBe(
          "edited",
        );

        expect(remainingMessages()).toEqual([edited]);
        expect(harness.removePersistedFile).not.toHaveBeenCalled();
      }),
  );

  it.effect("removes the delivered message when no edit was accepted", () =>
    Effect.gen(function* () {
      const message = queuedMessage({ messageId: "message-clean", text: "hello" });
      yield* Effect.promise(() => harness.manager.enqueue(message));
      const deliveryRevision = harness.manager.revisionOf(message.messageId);

      expect(yield* completeQueuedMessageDelivery(message, deliveryRevision, undefined)).toBe(
        "removed",
      );

      expect(remainingMessages()).toEqual([]);
      expect(appAtomRegistry.get(acknowledgedThreadMessagesAtom)).toEqual([message]);
    }),
  );
});

describe("thread outbox recovery rollback", () => {
  it("reopens a rejected task with setup edits and every attachment, even above the send cap", async () => {
    const message = queuedMessage({ messageId: "failed-setup", text: "Original prompt" });
    const sourceKey = `${message.environmentId}:${message.threadId}`;
    const targetKey = "new-task:restored-failed-setup";
    const files = Array.from(
      { length: 10 },
      (_, index) =>
        queuedMessage({
          messageId: `attachment-${index}`,
          text: "",
          fileUri: `file:///file-${index}`,
        }).attachments[0]!,
    );
    appAtomRegistry.set(composerDrafts.composerDraftsAtom, {
      [targetKey]: { text: message.text, attachments: files.slice(0, 8) },
      [sourceKey]: { text: "Please include tests", attachments: files.slice(8) },
    });
    await recoverFailedThreadDraft(message);
    expect(composerDrafts.getComposerDraftSnapshot(targetKey)).toMatchObject({
      text: "Original prompt\n\nPlease include tests",
      attachments: files,
    });
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey)).toMatchObject({
      text: "",
      attachments: [],
    });
    await recoverFailedThreadDraft(message);
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      "Original prompt\n\nPlease include tests",
    );
  });

  it.effect("restores a rejected new task as its own draft for the project", () =>
    Effect.gen(function* () {
      const message: QueuedThreadMessage = {
        ...queuedMessage({ messageId: "message-creation-restore", text: "new task text" }),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" },
        creation: {
          projectId: ProjectId.make("project-1"),
          workspaceMode: "local",
          branch: null,
          worktreePath: null,
        },
      };
      yield* Effect.promise(() => harness.manager.enqueue(message));

      expect(yield* restoreRejectedQueuedMessage(message, "rejected by server")).toBe("restored");

      expect(
        composerDrafts.getComposerDraftSnapshot(`new-task:restored-${message.messageId}`),
      ).toMatchObject({
        text: message.text,
        attachments: message.attachments,
        modelSelection: message.modelSelection,
        project: {
          environmentId: message.environmentId,
          projectId: message.creation!.projectId,
          createdAt: message.createdAt,
        },
      });
      expect(remainingMessages()).toEqual([]);
      expect(appAtomRegistry.get(threadComposerErrorsAtom)).toEqual({});
      expect(
        appAtomRegistry.get(pendingThreadCreationOutcomesAtom)[
          `${message.environmentId}:${message.threadId}`
        ],
      ).toEqual({ kind: "failed", message, reason: "rejected by server" });
    }),
  );

  it.effect("rolls a failed recovery merge back so the retry cannot duplicate the text", () =>
    Effect.gen(function* () {
      const message = queuedMessage({ messageId: "message-restore", text: "queued text" });
      const draftKey = `${message.environmentId}:${message.threadId}`;
      appAtomRegistry.set(composerDrafts.composerDraftsAtom, {
        [draftKey]: { text: "typed offline", attachments: [] },
      });
      yield* Effect.promise(() => harness.manager.enqueue(message));

      harness.draftFile.setWriteError(new Error("disk full"));
      expect(yield* restoreRejectedQueuedMessage(message, "too large")).toBe("retry");

      expect(composerDrafts.getComposerDraftSnapshot(draftKey).text).toBe("typed offline");
      expect(remainingMessages()).toEqual([message]);

      harness.draftFile.setWriteError(null);
      expect(yield* restoreRejectedQueuedMessage(message, "too large")).toBe("restored");

      expect(composerDrafts.getComposerDraftSnapshot(draftKey).text).toBe(
        "typed offline\n\nqueued text",
      );
      expect(remainingMessages()).toEqual([]);
      expect(appAtomRegistry.get(threadComposerErrorsAtom)[draftKey]?.message).toBe("too large");
    }),
  );
});

describe("thread outbox reference grants", () => {
  const source = {
    environmentId: EnvironmentId.make("environment-2"),
    threadId: ThreadId.make("thread-2"),
    title: "Elsewhere",
  };
  const referring = (messageId: string): QueuedThreadMessage => ({
    ...queuedMessage({ messageId, text: "see that thread" }),
    threadReferences: [source],
    context: { version: 1, records: [] },
  });
  /** Each grant issued answers with a context of its own, so a reused one is the same object. */
  const machines = () => {
    const issued: Array<Parameters<typeof grantQueuedThreadReferences>[0]> = [];
    let refuse = false;
    const grant: typeof grantQueuedThreadReferences = async (input) => {
      issued.push(input);
      return refuse
        ? { ok: false, reason: "unavailable", message: "" }
        : { ok: true, context: { version: 1, records: [] } };
    };
    const refusing = new Set<EnvironmentId>();
    return {
      issued,
      grant,
      serves: (environmentId: EnvironmentId) => !refusing.has(environmentId),
      refuse: (value: boolean) => {
        refuse = value;
      },
      /** A machine stops serving references, as one updated to an older Noli would. */
      stopServing: (environmentId: EnvironmentId) => refusing.add(environmentId),
    };
  };

  it.effect("reuses a message's grants when its send is tried again", () =>
    Effect.gen(function* () {
      const fake = machines();
      const message = referring("message-retried");
      const first = yield* grantReferencesFor(message, () => true, fake);
      const retried = yield* grantReferencesFor(message, () => true, fake);
      expect(fake.issued).toHaveLength(1);
      expect(first.ok && retried.ok && retried.context === first.context).toBe(true);
      // A message changed meanwhile is not sent on them.
      expect(yield* grantReferencesFor(message, () => false, fake)).toMatchObject({
        ok: false,
        reason: "cancelled",
      });
      // A machine that no longer serves references is asked again, which refuses with the reason.
      fake.stopServing(source.environmentId);
      yield* grantReferencesFor(message, () => true, fake);
      expect(fake.issued).toHaveLength(2);
    }),
  );

  it.effect("keeps the last hundred messages' grants, dropping the oldest first", () =>
    Effect.gen(function* () {
      const fake = machines();
      const messages = Array.from({ length: 101 }, (_, index) =>
        referring(`message-kept-${index}`),
      );
      for (const message of messages) yield* grantReferencesFor(message, () => true, fake);
      expect(fake.issued).toHaveLength(101);
      // The newest is still reused; the oldest went to make room and is granted again.
      yield* grantReferencesFor(messages[100]!, () => true, fake);
      expect(fake.issued).toHaveLength(101);
      yield* grantReferencesFor(messages[0]!, () => true, fake);
      expect(fake.issued).toHaveLength(102);
    }),
  );

  it.effect("grants again for a changed message, a failed grant, or grants near expiry", () =>
    Effect.gen(function* () {
      const fake = machines();
      const message = referring("message-renewed");
      yield* grantReferencesFor(message, () => true, fake);
      const edited: QueuedThreadMessage = {
        ...message,
        threadReferences: [source, { ...source, threadId: ThreadId.make("thread-3") }],
      };
      yield* grantReferencesFor(edited, () => true, fake);
      expect(fake.issued).toHaveLength(2);

      fake.refuse(true);
      const other = referring("message-refused");
      expect((yield* grantReferencesFor(other, () => true, fake)).ok).toBe(false);
      fake.refuse(false);
      expect((yield* grantReferencesFor(other, () => true, fake)).ok).toBe(true);
      expect(fake.issued).toHaveLength(4);

      yield* TestClock.adjust(REFERENCE_GRANT_REUSE_MS);
      yield* grantReferencesFor(edited, () => true, fake);
      expect(fake.issued).toHaveLength(5);
    }),
  );

  it.effect("grants again after a send the server answered with a failure, not one lost", () =>
    Effect.gen(function* () {
      const fake = machines();
      const message = referring("message-answered");
      yield* grantReferencesFor(message, () => true, fake);
      // The answer was lost (the session closed on it, or the transport): the machine may hold
      // them, so kept.
      forgetGrantsAfter(message.messageId, AsyncResult.failure(Cause.interrupt()));
      forgetGrantsAfter(
        message.messageId,
        AsyncResult.failure(
          Cause.fail(
            new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: "socket closed",
                cause: new Error("socket closed"),
              }),
            }),
          ),
        ),
      );
      // Never answered in time, or never sent: kept too.
      forgetGrantsAfter(
        message.messageId,
        AsyncResult.failure(
          Cause.fail(
            new EnvironmentRpcUnavailableError({
              environmentId: message.environmentId,
              message: "no answer in time",
            }),
          ),
        ),
      );
      yield* grantReferencesFor(message, () => true, fake);
      expect(fake.issued).toHaveLength(1);
      // The server answered with a failure: the machine may have refused or lost them.
      forgetGrantsAfter(message.messageId, AsyncResult.failure(Cause.fail(new Error("refused"))));
      yield* grantReferencesFor(message, () => true, fake);
      expect(fake.issued).toHaveLength(2);
    }),
  );

  it.effect("reuses grants for a copy whose keys came back in another order", () =>
    Effect.gen(function* () {
      const fake = machines();
      const record = {
        kind: "thread",
        contextId: "ctx-1",
        label: "Elsewhere",
        threadId: "thread-2",
      };
      const message: QueuedThreadMessage = {
        ...referring("message-reordered"),
        context: { version: 1, records: [record], note: "kept" } as never,
      };
      yield* grantReferencesFor(message, () => true, fake);
      const reordered = {
        ...message,
        threadReferences: [
          { title: source.title, threadId: source.threadId, environmentId: source.environmentId },
        ],
        // Nested too: a record read back with its keys in another order.
        context: {
          note: "kept",
          records: [
            { threadId: "thread-2", label: "Elsewhere", contextId: "ctx-1", kind: "thread" },
          ],
          version: 1,
        } as never,
      };
      yield* grantReferencesFor(reordered, () => true, fake);
      expect(fake.issued).toHaveLength(1);
    }),
  );

  it.effect(
    "never reuses grants for another destination or context, but does for a rebuilt copy",
    () =>
      Effect.gen(function* () {
        const fake = machines();
        const message = referring("message-moved");
        yield* grantReferencesFor(message, () => true, fake);
        for (const changed of [
          { ...message, threadId: ThreadId.make("thread-elsewhere") },
          { ...message, environmentId: EnvironmentId.make("environment-elsewhere") },
          { ...message, context: { version: 1 as const, records: [], note: "edited" } as never },
        ]) {
          const before = fake.issued.length;
          yield* grantReferencesFor(changed, () => true, fake);
          expect(fake.issued).toHaveLength(before + 1);
          expect(fake.issued.at(-1)?.destination).toEqual({
            environmentId: changed.environmentId,
            threadId: changed.threadId,
          });
          // Back to the original, which the changed attempt replaced: granted again.
          yield* grantReferencesFor(message, () => true, fake);
          expect(fake.issued).toHaveLength(before + 2);
        }
        // The same message read back from the outbox, an equal copy, reuses the last grants.
        const issued = fake.issued.length;
        yield* grantReferencesFor(structuredClone(message), () => true, fake);
        expect(fake.issued).toHaveLength(issued);
      }),
  );
});
