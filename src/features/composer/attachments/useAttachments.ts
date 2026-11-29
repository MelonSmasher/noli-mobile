import type { ImageAttachment } from "@melonsmasher/noli-contracts";
import { MAX_IMAGES, mergeDraftFiles } from "@melonsmasher/noli-presentation/composer";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { encodeBase64 } from "./base64";

import type { ComposerPort } from "../port";
import type { ComposerController } from "../useComposer";
import type { FittedImage } from "./fit";
import { checkImages, type ImageSize } from "./limits";
import { pasteImage, pickDocuments, pickImages, type AttachSource, type PickResult } from "./pick";

/** A fitted image as it travels in a queued message (`queued.edit{images}`). */
export function fittedToImageAttachment(image: FittedImage): ImageAttachment {
  return { name: image.name, mime_type: image.mimeType, data: encodeBase64(image.bytes) };
}

/** Decoded size of a base64 attachment, without decoding it. */
function base64Bytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

export interface Attachments {
  pick(source: AttachSource): Promise<void>;
  readonly busy: boolean;
}

/**
 * Adds picked images and files to the draft — or to the queued message being
 * edited — after Noli's limits pass for the whole batch (desktop
 * `attachDraftFiles`: no change until every file and limit passes). Refusals
 * go to the composer's error dock.
 */
export function useAttachments(port: ComposerPort, composer: ComposerController): Attachments {
  const [busy, setBusy] = useState(false);
  const latest = useRef({ port, composer });
  useLayoutEffect(() => {
    latest.current = { port, composer };
  });

  const pick = useCallback(async (source: AttachSource) => {
    const { port: before, composer: start } = latest.current;
    const existing: ImageSize[] = start.edit
      ? start.edit.images.map((image) => ({
          name: image.name,
          mimeType: image.mime_type,
          bytes: base64Bytes(image.data),
        }))
      : (before.draft?.attachments ?? []).flatMap((id) => {
          const record = before.attachments.get(id);
          return record
            ? [{ name: record.name, mimeType: record.mimeType, bytes: record.bytes }]
            : [];
        });
    const remaining = MAX_IMAGES - existing.length;
    setBusy(true);
    try {
      let result: PickResult;
      if (source === "documents") result = await pickDocuments(remaining);
      else if (source === "paste") result = await pasteImage(remaining);
      else result = await pickImages(source, remaining);
      const { port: now, composer: current } = latest.current;
      // The conversation changed while the picker was open: attach nothing.
      if (
        now.machineId !== before.machineId ||
        now.threadId !== before.threadId ||
        now.childId !== before.childId
      )
        return;
      for (const error of result.errors) current.say(error);
      const refusal = checkImages(
        existing,
        result.images.map((image) => ({
          name: image.name,
          mimeType: image.mimeType,
          bytes: image.bytes.byteLength,
        })),
      );
      if (refusal) {
        current.say(refusal);
        return;
      }
      if (result.references.length) {
        try {
          current.setText(
            mergeDraftFiles(current.text, [], { images: [], references: [...result.references] })
              .text,
          );
        } catch (error) {
          current.say(error instanceof Error ? error.message : String(error));
          return;
        }
      }
      if (current.edit) {
        current.setEditImages([
          ...current.edit.images,
          ...result.images.map(fittedToImageAttachment),
        ]);
        return;
      }
      for (const image of result.images) {
        try {
          await now.addAttachment({
            name: image.name,
            mimeType: image.mimeType,
            bytes: image.bytes,
          });
        } catch (error) {
          current.say(error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      setBusy(false);
    }
  }, []);

  return { pick, busy };
}
