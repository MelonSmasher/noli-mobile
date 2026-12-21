import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Hash from "effect/Hash";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { readableComposerAttachmentUri } from "./composerAttachmentStore";
import type { DraftComposerImageAttachment } from "./composerImages";
import { purgedCacheDirectoryUri } from "./purgedCacheFiles";
import { purgeGenerationAtom } from "./purgeGeneration";
import { uuidv4 } from "./uuid";

const PREVIEW_CACHE_DIRECTORY = "noli-composer-previews";

async function materializeDataUrlPreview(id: string, dataUrl: string): Promise<string | null> {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const { Directory, File } = await import("expo-file-system");
  const mimeType = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? "image/jpeg";
  const extension = (mimeType.split("/")[1] ?? "jpg").replace("jpeg", "jpg");
  const directory = new Directory(purgedCacheDirectoryUri(), PREVIEW_CACHE_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  const file = new File(directory, `${id}.${extension}`);
  if (file.exists) return file.uri;
  // Write beside the cache entry and move it in, so a failed or interrupted write is never reused.
  // Named per write: a write begun before a purge can still be running beside the one after it.
  const partial = new File(directory, `${id}.${extension}.${uuidv4()}.partial`);
  partial.create();
  try {
    await partial.write(dataUrl.slice(comma + 1), { encoding: "base64" });
  } catch (error) {
    partial.delete();
    throw error;
  }
  try {
    await partial.move(file);
  } catch (error) {
    if (partial.exists) partial.delete();
    // The other write moved its copy in first.
    if (file.exists) return file.uri;
    throw error;
  }
  return file.uri;
}

const inFlightPreviews = new Map<string, Promise<string | null>>();

// A render reads the atom before its effect subscribes, so the registry can drop and rebuild it
// mid-write; that rebuild joins the write. A write begun before a purge is not joined after it.
function materializePreviewOnce(
  id: string,
  dataUrl: string,
  generation: number,
): Promise<string | null> {
  const key = `${generation}:${id}`;
  const pending = inFlightPreviews.get(key);
  if (pending) return pending;
  const next = materializeDataUrlPreview(id, dataUrl).finally(() => inFlightPreviews.delete(key));
  inFlightPreviews.set(key, next);
  return next;
}

class ImagePreviewCacheError extends Schema.TaggedError<ImagePreviewCacheError>()(
  "ImagePreviewCacheError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not cache an image preview.";
  }
}

/**
 * Keyed by attachment id only: the cached file is named by id, and an upload
 * reference landing on the same draft must not restart materialization and
 * blank the preview. Hashing the id also avoids rehashing a multi-megabyte data URL.
 */
export class MaterializedPreviewKey implements Equal.Equal {
  constructor(readonly attachment: DraftComposerImageAttachment) {}
  [Equal.symbol](that: unknown): boolean {
    return that instanceof MaterializedPreviewKey && that.attachment.id === this.attachment.id;
  }
  [Hash.symbol](): number {
    return Hash.string(this.attachment.id);
  }
}

export const materializedPreviewAtom = Atom.family(({ attachment }: MaterializedPreviewKey) =>
  Atom.make((get) => {
    // A purge deletes the file; writing it again afterwards keeps the preview showing.
    const generation = get(purgeGenerationAtom);
    return Effect.tryPromise({
      try: () => materializePreviewOnce(attachment.id, attachment.previewUri, generation),
      catch: (cause) => new ImagePreviewCacheError({ cause }),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("[composer-attachments] could not cache an image preview", error).pipe(
          Effect.as(null),
        ),
      ),
    );
  }).pipe(Atom.withLabel(`composer-image-preview:${attachment.id}`)),
);

/**
 * The readable working copy of an attachment file: written again from its sealed copy after each
 * purge, or the URI itself for a file this app does not own. Null when it cannot be read.
 */
export const composerAttachmentWorkingCopyAtom = Atom.family((fileUri: string) =>
  Atom.make((get) => {
    get(purgeGenerationAtom);
    return Effect.tryPromise({
      try: () => readableComposerAttachmentUri(fileUri),
      catch: (cause) => new ImagePreviewCacheError({ cause }),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("[composer-attachments] could not read an attachment file", error).pipe(
          Effect.as(null),
        ),
      ),
    );
  }).pipe(Atom.withLabel(`composer-attachment-file:${fileUri}`)),
);
