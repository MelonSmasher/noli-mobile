import { EnvironmentId, MessageId, ThreadId } from "@noli/contracts";
import * as Schema from "effect/Schema";

import { protectedDocuments } from "../persistence/protected-documents";
import {
  decodeQueuedThreadMessage,
  encodeQueuedThreadMessage,
  type QueuedThreadMessage,
} from "./thread-outbox-model";

const THREAD_OUTBOX_PREFIX = "thread-outbox/";

const inFlightWrites = new Set<Promise<void>>();

function trackInFlightWrite(operation: Promise<void>): Promise<void> {
  inFlightWrites.add(operation);
  void operation.catch(() => undefined).finally(() => inFlightWrites.delete(operation));
  return operation;
}

/** Waits for in-flight writes before app-update restart. */
export async function flushThreadOutboxWrites(): Promise<void> {
  while (inFlightWrites.size > 0) {
    await Promise.allSettled(inFlightWrites);
  }
}

export class ThreadOutboxStorageError extends Schema.TaggedError<ThreadOutboxStorageError>()(
  "ThreadOutboxStorageError",
  {
    operation: Schema.Literals(["load", "read-message", "write", "remove"]),
    environmentId: Schema.NullOr(EnvironmentId),
    threadId: Schema.NullOr(ThreadId),
    messageId: Schema.NullOr(MessageId),
    fileName: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Thread outbox storage operation ${this.operation} failed for environment ${this.environmentId ?? "unknown"}, thread ${this.threadId ?? "unknown"}, message ${this.messageId ?? "unknown"}, file ${this.fileName ?? "unknown"}.`;
  }
}

export interface ThreadOutboxLoadResult {
  readonly messages: ReadonlyArray<QueuedThreadMessage>;
  readonly errors: ReadonlyArray<ThreadOutboxStorageError>;
}

export interface ThreadOutboxStorage {
  readonly load: () => Promise<ThreadOutboxLoadResult>;
  readonly write: (message: QueuedThreadMessage) => Promise<void>;
  readonly remove: (message: QueuedThreadMessage) => Promise<void>;
}

function messageFileName(messageId: MessageId): string {
  return `${encodeURIComponent(messageId)}.json`;
}

/** Each queued message is a document in the client database, which is encrypted. */
function messageDocument(fileName: string): string {
  return `${THREAD_OUTBOX_PREFIX}${fileName}`;
}

/**
 * Rejects while `storage` still holds a queued message of `environmentId`. The outbox manager logs
 * a message it could not delete and goes on, so a cleanup that must be confirmed checks this.
 */
export async function assertEnvironmentOutboxCleared(
  storage: ThreadOutboxStorage,
  environmentId: EnvironmentId,
): Promise<void> {
  const { messages } = await storage.load();
  const left = messages.filter((message) => message.environmentId === environmentId).length;
  if (left > 0) {
    throw new Error(`${left} queued message(s) of a removed environment are still stored.`);
  }
}

export const expoThreadOutboxStorage: ThreadOutboxStorage = {
  load: async () => {
    const messages: QueuedThreadMessage[] = [];
    const errors: ThreadOutboxStorageError[] = [];
    try {
      for (const entry of await protectedDocuments().list(THREAD_OUTBOX_PREFIX)) {
        const fileName = entry.name.slice(THREAD_OUTBOX_PREFIX.length);
        if (!fileName.endsWith(".json")) continue;
        try {
          messages.push(decodeQueuedThreadMessage(JSON.parse(entry.payload) as unknown));
        } catch (cause) {
          errors.push(
            new ThreadOutboxStorageError({
              operation: "read-message",
              environmentId: null,
              threadId: null,
              messageId: null,
              fileName,
              cause,
            }),
          );
        }
      }
    } catch (cause) {
      throw new ThreadOutboxStorageError({
        operation: "load",
        environmentId: null,
        threadId: null,
        messageId: null,
        fileName: null,
        cause,
      });
    }
    return { messages, errors };
  },
  write: async (message) => {
    const fileName = messageFileName(message.messageId);
    try {
      await trackInFlightWrite(
        protectedDocuments().write(
          messageDocument(fileName),
          JSON.stringify(encodeQueuedThreadMessage(message)),
        ),
      );
    } catch (cause) {
      throw new ThreadOutboxStorageError({
        operation: "write",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        fileName,
        cause,
      });
    }
  },
  remove: async (message) => {
    const fileName = messageFileName(message.messageId);
    try {
      await protectedDocuments().remove(messageDocument(fileName));
    } catch (cause) {
      throw new ThreadOutboxStorageError({
        operation: "remove",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        fileName,
        cause,
      });
    }
  },
};
