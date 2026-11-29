import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES } from "@melonsmasher/noli-presentation/composer";

/**
 * Prompt text and encoded pictures together stay within 30 MiB
 * (`MAX_PROMPT_BYTES`, noli `crates/noli-protocol/src/message.rs:55-59`);
 * the server counts each image's base64 length, name and MIME type.
 */
export const MAX_ENCODED_IMAGE_BYTES = 30 * 1024 * 1024;

export const TOO_MANY_IMAGES = `A message supports at most ${MAX_IMAGES} images. Remove an image first.`;

export interface ImageSize {
  readonly name?: string;
  readonly mimeType: string;
  readonly bytes: number;
}

export interface AddedImage extends ImageSize {
  readonly name: string;
}

const encoder = new TextEncoder();

/** What one image adds to the prompt: its padded base64 plus name and MIME type. */
function encodedSize(image: ImageSize): number {
  return (
    4 * Math.ceil(image.bytes / 3) +
    encoder.encode(image.name ?? "").length +
    encoder.encode(image.mimeType).length
  );
}

/** Desktop's refusal for a type the server rejects (`validateDraftFiles`). */
export function unsupportedImageMessage(name: string, mimeType: string): string | null {
  return IMAGE_TYPES.includes(mimeType) ? null : `${name}: use PNG, JPEG, WebP or GIF images.`;
}

/**
 * Noli's server limits for images about to join the draft, checked after
 * fitting: the visible reason the whole batch is refused, or `null`.
 */
export function checkImages(
  existing: readonly ImageSize[],
  adding: readonly AddedImage[],
): string | null {
  for (const image of adding) {
    const unsupported = unsupportedImageMessage(image.name, image.mimeType);
    if (unsupported) return unsupported;
    if (image.bytes === 0) return `${image.name}: the image is empty.`;
    if (image.bytes > MAX_IMAGE_BYTES) return `${image.name}: images must be 5 MiB or smaller.`;
  }
  if (existing.length + adding.length > MAX_IMAGES) return TOO_MANY_IMAGES;
  const total = [...existing, ...adding].reduce((sum, image) => sum + encodedSize(image), 0);
  if (total > MAX_ENCODED_IMAGE_BYTES)
    return "Images must total at most 30 MiB once encoded. Remove an image first.";
  return null;
}
