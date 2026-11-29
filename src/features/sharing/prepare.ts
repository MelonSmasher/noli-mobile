import {
  IMAGE_TYPES,
  MAX_IMAGES,
  mergeDraftFiles,
  readWholeFile,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";

import { joinSource, splitSource } from "../composer/chips";
import type { FittedImage, PickedImage } from "../composer/attachments/fit";
import { checkImages } from "../composer/attachments/limits";
import { isHeic, normalizeImageType } from "../composer/attachments/fit";
import type { DraftContent } from "../../storage/drafts";
import { join, type InboxShare, type ShareFiles } from "./inbox";

/*
 * What a share becomes in a draft, by the composer's rules:
 * images through the composer's fit (PNG/JPEG over 2000 px downscaled, HEIC to
 * JPEG, others unchanged) and Noli's image limits (≤4, ≤5 MiB, PNG, JPEG,
 * WebP, GIF); other files through desktop's whole-file encoder (text ≤120
 * KiB, binary ≤90 KiB, 512 KiB captured in all); text and links as prose.
 * Whatever doesn't fit is listed with the reason, never dropped silently,
 * and the result is only ever an editable draft.
 */

export interface Rejection {
  readonly name: string;
  readonly reason: string;
}

export interface PreparedShare {
  readonly id: string;
  readonly createdMs: number;
  /** Shared text and links, as the draft's prose. */
  readonly text: string;
  readonly images: readonly FittedImage[];
  readonly references: readonly ContextReference[];
  readonly rejected: readonly Rejection[];
}

export type FitImage = (image: PickedImage) => Promise<FittedImage>;

const TOO_MANY = `A message holds at most ${MAX_IMAGES} images; this one was left out.`;

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Reads, fits and encodes a share from the inbox. */
export async function prepareShare(
  share: InboxShare,
  files: Pick<ShareFiles, "readBytes">,
  fit: FitImage,
): Promise<PreparedShare> {
  const prose: string[] = [];
  const links: string[] = [];
  const images: FittedImage[] = [];
  const references: ContextReference[] = [];
  const rejected: Rejection[] = [];
  for (const item of share.manifest.items) {
    switch (item.kind) {
      case "text":
        prose.push(item.text.trim());
        break;
      case "url":
        links.push(item.url);
        break;
      case "unreadable":
        rejected.push({
          name: item.name,
          reason:
            item.reason === "too_large"
              ? "Larger than 32 MiB, so it wasn't copied."
              : item.reason === "too_long"
                ? "Longer than 1 MiB of text, so it wasn't added."
                : item.reason === "gone"
                  ? "Noli closed before it was copied, and the sharing app no longer lets Noli read it. Share it again."
                  : "It couldn't be copied from the sharing app.",
        });
        break;
      case "file": {
        const uri = join(share.directory, item.file);
        const type = normalizeImageType(item.mimeType, item.name);
        if (IMAGE_TYPES.includes(type) || isHeic(type)) {
          if (images.length >= MAX_IMAGES) {
            rejected.push({ name: item.name, reason: TOO_MANY });
            break;
          }
          try {
            const fitted = await fit({ uri, name: item.name, mimeType: type });
            const refusal = checkImages(
              [],
              [{ name: fitted.name, mimeType: fitted.mimeType, bytes: fitted.bytes.byteLength }],
            );
            if (refusal) rejected.push({ name: item.name, reason: refusal });
            else images.push(fitted);
          } catch (error) {
            rejected.push({
              name: item.name,
              reason: message(error, "The image can't be decoded."),
            });
          }
          break;
        }
        try {
          references.push(
            await readWholeFile({
              name: item.name,
              type: item.mimeType ?? "application/octet-stream",
              size: item.bytes ?? 0,
              arrayBuffer: async () => {
                const bytes = await files.readBytes(uri);
                return bytes.buffer.slice(
                  bytes.byteOffset,
                  bytes.byteOffset + bytes.byteLength,
                ) as ArrayBuffer;
              },
            }),
          );
        } catch (error) {
          rejected.push({
            name: item.name,
            reason: message(error, `Could not read ${item.name}.`),
          });
        }
        break;
      }
    }
  }
  return {
    id: share.manifest.id,
    createdMs: share.manifest.createdMs,
    text: [...prose.filter(Boolean), ...links].join("\n\n"),
    images,
    references,
    rejected,
  };
}

export interface SharePlan {
  /** Images that join a draft already holding `existingImages`. */
  readonly images: readonly FittedImage[];
  /** Images left out because the draft is full. */
  readonly rejected: readonly Rejection[];
}

/** The share's images that fit beside a draft's `existingImages`, in order. */
export function planImages(share: PreparedShare, existingImages: number): SharePlan {
  const room = Math.max(0, MAX_IMAGES - existingImages);
  return {
    images: share.images.slice(0, room),
    rejected: share.images.slice(room).map((image) => ({
      name: image.name,
      reason:
        existingImages > 0
          ? `The draft already has ${existingImages} of ${MAX_IMAGES} images; this one was left out.`
          : TOO_MANY,
    })),
  };
}

/**
 * The draft with the share added: its prose after the draft's prose, its
 * files as chips after the draft's chips (each refused one is reported to
 * `reject`), its images after the draft's.
 */
export function mergeShare(
  current: DraftContent,
  share: PreparedShare,
  imageIds: readonly number[],
  reject: (rejection: Rejection) => void,
): DraftContent {
  const { prose, chips } = splitSource(current.text);
  const joined = share.text
    ? prose.trim()
      ? `${prose.replace(/\s+$/, "")}\n\n${share.text}`
      : share.text
    : prose;
  let text = joinSource(joined, chips);
  for (const reference of share.references) {
    try {
      text = mergeDraftFiles(text, [], { images: [], references: [reference] }).text;
    } catch (error) {
      reject({ name: reference.label, reason: message(error, "It doesn't fit in the draft.") });
    }
  }
  return { text, attachments: [...current.attachments, ...imageIds] };
}
