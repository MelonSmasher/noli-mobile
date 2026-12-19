import {
  makeThreadTriageOutboxStore,
  ThreadTriageOutboxStorageError,
} from "@noli/client-runtime/platform";
import * as Effect from "effect/Effect";

import { protectedDocuments } from "../persistence/protected-documents";

const OUTBOX_DOCUMENT = "thread-triage-outbox.json";

// This process is the document's only writer, so once read, memory matches it and the read
// on each shell status change (several per resume) skips the database.
let stored: string | null | undefined;
// An interrupted update's promise keeps running, so updates queue here rather than on the fiber.
let settled: Promise<void> = Promise.resolve();

/** A document outside the client cache, so clearing cached data keeps unsynced settles and snoozes. */
export const mobileThreadTriageOutboxStore = makeThreadTriageOutboxStore((next) =>
  Effect.tryPromise({
    try: () => {
      const update = settled.then(async () => {
        if (stored === undefined) {
          stored = await protectedDocuments().read(OUTBOX_DOCUMENT);
        }
        const value = next(stored);
        if (value === null) return;
        await protectedDocuments().write(OUTBOX_DOCUMENT, value);
        stored = value;
      });
      settled = update.catch(() => undefined);
      return update;
    },
    catch: (cause) => new ThreadTriageOutboxStorageError({ cause }),
  }),
);
