import { normalizePurgeUri } from "./purgeDirectory";

export interface SentImageHandoff {
  readonly uri: string;
  readonly aspectRatio: number;
}

// A sent image's local pixels and shape, so the pending bubble and then the delivered copy open at
// their final size over pixels already on screen instead of a placeholder that later resizes.
// The server re-ids attachments into the thread, so delivered images match by message and position.
const MAX_ENTRIES = 64;
const images = new Map<string, SentImageHandoff>();

function remember(key: string, image: SentImageHandoff) {
  if (!Number.isFinite(image.aspectRatio) || image.aspectRatio <= 0) return;
  images.delete(key);
  images.set(key, image);
  if (images.size > MAX_ENTRIES) images.delete(images.keys().next().value!);
}

export function rememberDraftImage(attachmentId: string, image: SentImageHandoff): void {
  remember(`draft:${attachmentId}`, image);
}

export function rememberSentImage(messageId: string, index: number, image: SentImageHandoff): void {
  remember(`message:${messageId}:${index}`, image);
}

/**
 * A purge deleted the files under `directoryUri`, such as composer previews: entries pointing at
 * them are dropped, so a bubble shows the attachment's own data instead of a missing file.
 */
export function forgetSentImagesUnder(directoryUri: string): void {
  const prefix = `${normalizePurgeUri(directoryUri)}/`;
  for (const [key, image] of images) {
    if (normalizePurgeUri(image.uri).startsWith(prefix)) images.delete(key);
  }
}

export function sentImageHandoff(
  messageId: string,
  index: number,
  draftAttachmentId?: string,
): SentImageHandoff | undefined {
  return (
    images.get(`message:${messageId}:${index}`) ??
    (draftAttachmentId === undefined ? undefined : images.get(`draft:${draftAttachmentId}`))
  );
}

/**
 * What a delivered image's bubble loads: its asset once the URL is known. Until then a handed-off
 * image shows only behind it, so a handoff file a purge removed can't fail the load and spend the
 * asset's one retry; with no handoff, the bubble waits.
 */
export function deliveredImageSource<Source>(
  asset: Source | null,
  handoff: SentImageHandoff | undefined,
): Source | "behind-handoff" | "wait" {
  if (asset !== null) return asset;
  return handoff === undefined ? "wait" : "behind-handoff";
}
