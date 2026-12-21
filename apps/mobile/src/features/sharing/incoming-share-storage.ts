import * as Schema from "effect/Schema";

import { protectedDocuments } from "../../persistence/protected-documents";
import { decodeIncomingShareDraft, type IncomingShareDraft } from "./incoming-share-model";

const INCOMING_SHARE_PREFIX = "incoming-shares/";

export class IncomingShareStorageError extends Schema.TaggedError<IncomingShareStorageError>()(
  "IncomingShareStorageError",
  {
    operation: Schema.Literals(["load", "write", "remove"]),
    shareId: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Incoming share storage operation ${this.operation} failed for ${this.shareId ?? "unknown"}.`;
  }
}

const isIncomingShareStorageError = Schema.is(IncomingShareStorageError);

function documentName(shareId: string): string {
  return `${INCOMING_SHARE_PREFIX}${encodeURIComponent(shareId)}.json`;
}

/** Each share waiting for review is a document in the client database, which is encrypted. */
export async function loadIncomingShareDrafts(options?: {
  readonly strict?: boolean;
}): Promise<ReadonlyArray<IncomingShareDraft>> {
  try {
    const drafts: IncomingShareDraft[] = [];
    for (const entry of await protectedDocuments().list(INCOMING_SHARE_PREFIX)) {
      if (!entry.name.endsWith(".json")) continue;
      try {
        drafts.push(decodeIncomingShareDraft(JSON.parse(entry.payload) as unknown));
      } catch (cause) {
        const error = new IncomingShareStorageError({ operation: "load", shareId: null, cause });
        if (options?.strict) {
          throw error;
        }
        console.warn("[incoming-share] ignored invalid persisted share", error);
      }
    }
    return drafts.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  } catch (cause) {
    if (isIncomingShareStorageError(cause)) {
      throw cause;
    }
    throw new IncomingShareStorageError({ operation: "load", shareId: null, cause });
  }
}

export async function writeIncomingShareDraft(draft: IncomingShareDraft): Promise<void> {
  try {
    await protectedDocuments().write(documentName(draft.id), JSON.stringify(draft));
  } catch (cause) {
    throw new IncomingShareStorageError({ operation: "write", shareId: draft.id, cause });
  }
}

export async function removeIncomingShareDraft(shareId: string): Promise<void> {
  try {
    await protectedDocuments().remove(documentName(shareId));
  } catch (cause) {
    throw new IncomingShareStorageError({ operation: "remove", shareId, cause });
  }
}
