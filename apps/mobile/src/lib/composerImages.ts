import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@noli/client-runtime/state/attachments";
import { errorDisplayMessage } from "@noli/client-runtime/errors";
import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type EnvironmentId,
  type PastedTextAttachmentSource,
  type UploadChatImageAttachment,
} from "@noli/contracts";
import type { AttachmentUploadStatus } from "@noli/client-runtime/state/attachment-uploads";
import type { ImagePickerResult } from "expo-image-picker";
import type { DocumentPickerResult } from "expo-document-picker";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";
import { estimateBase64ByteSize } from "./base64";
import {
  isComposerAttachmentFileRetained,
  isDocumentPickerCacheFile,
  isImagePickerCacheFile,
} from "./composerAttachmentFiles";
import { composerAttachmentStore } from "./composerAttachmentStore";
import { holdWhileInUse } from "./purgedCacheFiles";
import { imageMimeType, imageMimeTypeFromBytes } from "@noli/shared/image";
import { videoMimeType } from "@noli/shared/video";
import {
  fitComposerImage,
  fitComposerImageFile,
  renderPhoto,
  renderPhotoFile,
} from "./composerImageFit";
import { beginForegroundHandoff } from "./foreground-handoff";
import { uuidv4 } from "./uuid";
import { writeFileAtomically } from "./atomic-file";

export interface DraftComposerImageAttachment extends Omit<UploadChatImageAttachment, "dataUrl"> {
  readonly id: string;
  readonly previewUri: string;
  readonly fileUri?: string;
  readonly dataUrl?: string;
  /** Every paste is stored under a new file name, so only this tells a repeated paste apart. */
  readonly contentDigest?: string;
  readonly uploadedAttachmentId?: string;
  readonly uploadEnvironmentId?: EnvironmentId;
}

export interface DraftComposerFileAttachment {
  readonly id: string;
  readonly type: "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly fileUri: string;
  readonly source?: PastedTextAttachmentSource;
  readonly uploadedAttachmentId?: string;
  readonly uploadEnvironmentId?: EnvironmentId;
}

export async function createPastedTextComposerAttachment(input: {
  readonly text: string;
  readonly name: string;
  readonly maxBytes: number;
}): Promise<DraftComposerFileAttachment> {
  const bytes = new TextEncoder().encode(input.text).byteLength;
  if (bytes <= 0) {
    throw new Error(m(msg("Clipboard is empty.")));
  }
  if (bytes > input.maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(input.name, input.maxBytes, m));
  }

  const { Directory, File } = await import("expo-file-system");
  const store = composerAttachmentStore();
  const { root, name } = store.directory();
  const directory = new Directory(root, name);
  directory.create({ idempotent: true, intermediates: true });
  const file = new File(directory, `${uuidv4()}-${input.name}`);
  await keepSealed(file, () => writeFileAtomically(file, input.text));
  return {
    id: uuidv4(),
    type: "file",
    name: input.name,
    mimeType: "text/plain;charset=utf-8",
    sizeBytes: bytes,
    fileUri: file.uri,
    source: { _tag: "pasted-text" },
  };
}

export type DraftComposerAttachment = DraftComposerImageAttachment | DraftComposerFileAttachment;

/**
 * Non-media attachments require chip references; missing references mean lost draft files.
 * A chip cannot retry an upload or show its progress, so a document whose upload failed joins
 * the strip until its retry finishes.
 */
export function composerStripAttachments(
  attachments: ReadonlyArray<DraftComposerAttachment>,
  uploadStatus: (attachment: DraftComposerAttachment) => AttachmentUploadStatus | undefined,
): ReadonlyArray<DraftComposerAttachment> {
  return attachments.filter((attachment) => {
    if (
      attachment.type === "image" ||
      imageMimeType(attachment) !== null ||
      videoMimeType(attachment) !== null
    ) {
      return true;
    }
    const upload = uploadStatus(attachment);
    return (
      upload?.status === "failed" || (upload?.status === "uploading" && upload.retrying === true)
    );
  });
}

/** Promote legacy document-picked images only when their originals fit the image contract. */
export function isComposerImageAttachment(
  attachment: DraftComposerAttachment,
): attachment is DraftComposerImageAttachment {
  return (
    attachment.type === "image" ||
    (attachment.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES &&
      imageMimeType(attachment) !== null)
  );
}

export type FileBackedComposerAttachment = DraftComposerAttachment & { readonly fileUri: string };

export function isFileBackedComposerAttachment(
  attachment: DraftComposerAttachment,
): attachment is FileBackedComposerAttachment {
  return attachment.fileUri !== undefined;
}

/** Legacy inline images have only a local draft id, so a remote asset lookup cannot load them. */
export function composerAttachmentInlineUri(
  attachment: DraftComposerAttachment | undefined,
): string | undefined {
  if (attachment === undefined || isFileBackedComposerAttachment(attachment)) return undefined;
  return attachment.type === "image" ? (attachment.dataUrl ?? attachment.previewUri) : undefined;
}

const OWNED_PASTED_IMAGE_DIRECTORY = "noli-composer-paste";
const ATTACHMENT_COPY_CHUNK_BYTES = 64 * 1024;

// Android's java.net.URI rejects characters expo-file-system leaves unencoded, such as `[` and `]`.
function safeComposerAttachmentName(name: string): string {
  return name.replace(/[^\w. -]/g, "-") || "file";
}

/**
 * Writes an attachment file the app owns, then seals it (section 9.3 of .noli-port/PORT-PLAN.md).
 * It is held through purges until sealed; a failed write or seal leaves nothing behind.
 */
async function keepSealed(
  file: { readonly uri: string; readonly exists: boolean; delete(): void },
  write: () => Promise<void>,
): Promise<void> {
  const store = composerAttachmentStore();
  const release = holdWhileInUse(file.uri);
  try {
    await write();
    await store.seal(file.uri);
  } catch (error) {
    try {
      if (file.exists) file.delete();
      await store.remove(file.uri);
    } catch (cleanupError) {
      console.warn("[composer-attachments] could not remove a partial attachment", cleanupError);
    }
    throw error;
  } finally {
    release();
  }
}

export async function persistComposerAttachmentFile(
  uri: string,
  name: string,
  maxBytes?: number,
): Promise<string> {
  const { Directory, File } = await import("expo-file-system");
  const store = composerAttachmentStore();
  const folder = store.directory();
  const directory = new Directory(folder.root, folder.name);
  directory.create({ idempotent: true, intermediates: true });
  const prefix = `${uuidv4()}-`;
  // The basename is ASCII. Keep its tail for the extension within the 255-byte filesystem limit.
  const nameBudget = 255 - prefix.length;
  const destination = new File(
    directory,
    prefix + safeComposerAttachmentName(name).slice(-nameBudget),
  );
  // A copy from another attachment of this app reads its working copy, written again if purged.
  const lease = await store.acquire(uri);
  try {
    const source = new File(lease?.uri ?? uri);
    await keepSealed(destination, () => copyAttachmentFile(source, destination, name, maxBytes));
  } finally {
    lease?.release();
  }
  return destination.uri;
}

async function copyAttachmentFile(
  source: InstanceType<typeof import("expo-file-system").File>,
  destination: InstanceType<typeof import("expo-file-system").File>,
  name: string,
  maxBytes: number | undefined,
): Promise<void> {
  const { FileMode } = await import("expo-file-system");
  const sourceSize = source.size;
  if (
    maxBytes !== undefined &&
    (sourceSize === null || (sourceSize === 0 && source.uri.startsWith("content:")))
  ) {
    destination.create();
    const reader = source.open(FileMode.ReadOnly);
    try {
      const writer = destination.open(FileMode.WriteOnly);
      try {
        let copiedBytes = 0;
        while (true) {
          const chunk = await reader.readBytes(
            Math.min(ATTACHMENT_COPY_CHUNK_BYTES, maxBytes - copiedBytes + 1),
          );
          if (chunk.byteLength === 0) {
            break;
          }
          copiedBytes += chunk.byteLength;
          if (copiedBytes > maxBytes) {
            throw new Error(fileAttachmentTooLargeMessage(name, maxBytes, m));
          }
          await writer.writeBytes(chunk);
        }
      } finally {
        writer.close();
      }
    } finally {
      reader.close();
    }
    return;
  }
  if (maxBytes !== undefined && sourceSize !== null && sourceSize > maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(name, maxBytes, m));
  }
  await source.copy(destination);
  // Android content streams may exceed reported size; validate the persisted copy.
  const copiedSize = destination.size;
  if (maxBytes !== undefined && copiedSize !== null && copiedSize > maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(name, maxBytes, m));
  }
}

async function ownedComposerImageAttachment(input: {
  readonly fileUri: string;
  readonly name: string;
  readonly mimeType: string;
  readonly contentDigest?: string;
}): Promise<DraftComposerImageAttachment> {
  try {
    const { File } = await import("expo-file-system");
    const sizeBytes = new File(input.fileUri).size;
    if (sizeBytes === null || sizeBytes <= 0) {
      throw new Error(m(msg`'${{ name: input.name }}' is empty or could not be read.`));
    }
    if (sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      throw new Error(
        fileAttachmentTooLargeMessage(input.name, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, m),
      );
    }
    return {
      ...input,
      id: uuidv4(),
      type: "image",
      sizeBytes,
      previewUri: input.fileUri,
    };
  } catch (error) {
    await removePersistedComposerAttachmentFile(input.fileUri);
    throw error;
  }
}

export async function removePersistedComposerAttachmentFile(uri: string): Promise<void> {
  try {
    if (isComposerAttachmentFileRetained(uri)) {
      return;
    }
    await composerAttachmentStore().remove(uri);
  } catch (error) {
    console.warn("[composer-attachments] could not remove local file", error);
  }
}

export async function createComposerFileAttachment(input: {
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number | null;
  readonly maxBytes: number;
}): Promise<DraftComposerFileAttachment> {
  if (input.sizeBytes !== null && input.sizeBytes > input.maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(input.name, input.maxBytes, m));
  }
  const { File } = await import("expo-file-system");
  const fileUri = await persistComposerAttachmentFile(input.uri, input.name, input.maxBytes);
  try {
    const sizeBytes = new File(fileUri).size ?? input.sizeBytes ?? 0;
    if (sizeBytes <= 0) {
      throw new Error(m(msg`'${{ name: input.name }}' is empty or could not be read.`));
    }
    if (sizeBytes > input.maxBytes) {
      throw new Error(fileAttachmentTooLargeMessage(input.name, input.maxBytes, m));
    }
    return {
      id: uuidv4(),
      type: "file",
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes,
      fileUri,
    };
  } catch (error) {
    await removePersistedComposerAttachmentFile(fileUri);
    throw error;
  }
}

/** Deletes the cache copies `getDocumentAsync({ copyToCacheDirectory: true })` made once they are consumed. */
export async function removeDocumentPickerCacheFiles(uris: ReadonlyArray<string>): Promise<void> {
  if (uris.length === 0) {
    return;
  }
  const { File, Paths } = await import("expo-file-system");
  for (const uri of uris) {
    if (!isDocumentPickerCacheFile(uri, Paths.cache.uri)) {
      continue;
    }
    try {
      const file = new File(uri);
      if (file.exists) {
        file.delete();
      }
    } catch (error) {
      console.warn("[composer-attachments] could not remove picker cache copy", error);
    }
  }
}

export async function pickComposerFiles(input: {
  readonly existingCount: number;
  readonly maxBytes?: number;
  readonly acceptSelection?: () => boolean;
}): Promise<{
  readonly files: ReadonlyArray<DraftComposerAttachment>;
  readonly error: string | null;
}> {
  const remainingSlots = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount;
  if (remainingSlots <= 0) {
    return {
      files: [],
      error: m(
        msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
      ),
    };
  }

  const { getDocumentAsync } = await import("expo-document-picker");
  const endHandoff = beginForegroundHandoff();
  let result: DocumentPickerResult;
  try {
    // Import a readable cache copy because FileSystem may not read provider URIs directly.
    result = await getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  } catch (cause) {
    return {
      files: [],
      error: errorDisplayMessage(cause, m) ?? m(msg("Could not open the file picker.")),
    };
  } finally {
    endHandoff();
  }
  if (result.canceled) {
    return { files: [], error: null };
  }

  const stagedUris = result.assets.map((asset) => asset.uri);
  try {
    if (input.acceptSelection?.() === false) {
      return { files: [], error: null };
    }

    const maxBytes = clampFileAttachmentUploadBytes(
      input.maxBytes ?? PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    );
    const attachments: DraftComposerAttachment[] = [];
    let error: string | null = null;
    let exceededAttachmentLimit = false;
    for (const file of result.assets) {
      if (attachments.length >= remainingSlots) {
        exceededAttachmentLimit = true;
        break;
      }
      // SAF can return blank display names, but the wire contract rejects them; fill before persisting.
      const name = file.name.trim().length > 0 ? file.name : "file";
      try {
        const mimeType = imageMimeType({ name, mimeType: file.mimeType ?? "" });
        const attachment = await createComposerFileAttachment({
          uri: file.uri,
          name,
          mimeType: file.mimeType || "application/octet-stream",
          sizeBytes: file.size ?? null,
          maxBytes:
            mimeType === null ? maxBytes : Math.max(maxBytes, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES),
        });
        if (mimeType === null || attachment.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
          attachments.push(attachment);
          continue;
        }
        let fileUri = attachment.fileUri;
        try {
          const candidate = await fitComposerImageFile({ uri: fileUri, mimeType }).catch(() => {
            throw new Error(m(msg`'${{ name }}' is empty or could not be read.`));
          });
          try {
            if (candidate !== null && candidate.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
              fileUri = await persistComposerAttachmentFile(
                candidate.uri,
                name,
                PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
              );
              await removePersistedComposerAttachmentFile(attachment.fileUri);
            }
          } finally {
            // Every resized copy, kept or not, is plaintext outside the purged cache directory.
            if (candidate !== null && candidate.uri !== attachment.fileUri) {
              await removeTemporaryPhoto(candidate.uri);
            }
          }
        } catch (cause) {
          await removePersistedComposerAttachmentFile(attachment.fileUri);
          throw cause;
        }
        attachments.push(await ownedComposerImageAttachment({ fileUri, name, mimeType }));
      } catch (cause) {
        error = errorDisplayMessage(cause, m) ?? m(msg`Could not read '${{ name }}'.`);
      }
    }
    if (exceededAttachmentLimit) {
      error = m(
        msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
      );
    }
    return { files: attachments, error };
  } finally {
    await removeDocumentPickerCacheFiles(stagedUris);
  }
}

async function loadImagePicker() {
  try {
    return await import("expo-image-picker");
  } catch (error) {
    throw new Error(m(msg("The photo library is unavailable right now.")), { cause: error });
  }
}

export type ComposerMediaSource =
  | "library"
  | { readonly takePhoto: () => Promise<ImagePickerResult | null> };

export async function removeTemporaryPhoto(uri: string) {
  try {
    const { File } = await import("expo-file-system");
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch (error) {
    console.warn("[composer-attachments] could not remove temporary photo", error);
  }
}

export async function pickComposerImages(input: {
  readonly existingCount: number;
  readonly source?: ComposerMediaSource;
}): Promise<{
  readonly images: ReadonlyArray<DraftComposerImageAttachment>;
  readonly error: string | null;
}> {
  const result = await pickComposerMedia(input);
  return {
    images: result.attachments.filter((attachment) => attachment.type === "image"),
    error: result.error,
  };
}

export async function pickComposerMedia(input: {
  readonly source?: ComposerMediaSource;
  readonly existingCount: number;
  readonly maxVideoBytes?: number;
  readonly acceptSelection?: () => boolean;
}): Promise<{
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly error: string | null;
}> {
  const remainingSlots = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount;
  if (remainingSlots <= 0) {
    return {
      attachments: [],
      error: m(
        msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
      ),
    };
  }

  const source = input.source ?? "library";
  // Android pickers report background state; guard against deferred restarts mid-pick.
  const endHandoff = beginForegroundHandoff();
  let result: ImagePickerResult | null;
  try {
    if (source !== "library") {
      result = await source.takePhoto();
    } else {
      const imagePicker = await loadImagePicker();
      result = await imagePicker.launchImageLibraryAsync({
        mediaTypes: input.maxVideoBytes === undefined ? ["images"] : ["images", "videos"],
        allowsMultipleSelection: true,
        selectionLimit: remainingSlots,
        // Base64 makes iOS decode all full-size photos and stalls JS with large strings; read bytes only as needed.
        base64: false,
        quality: 1,
        shouldDownloadFromNetwork: true,
      });
    }
  } catch (error) {
    return {
      attachments: [],
      error:
        source !== "library"
          ? m(msg("Could not open the camera."))
          : (errorDisplayMessage(error, m) ?? m(msg("Could not open the photo library."))),
    };
  } finally {
    endHandoff();
  }

  if (!result || result.canceled) return { attachments: [], error: null };
  try {
    if (input.acceptSelection?.() === false) return { attachments: [], error: null };
    return await prepareComposerMedia(result.assets, remainingSlots, input.maxVideoBytes);
  } finally {
    if (source !== "library") {
      for (const asset of result.assets) await removeTemporaryPhoto(asset.uri);
    } else {
      // The picker copied each library pick into its cache folder; each was copied on above.
      const { Paths } = await import("expo-file-system");
      for (const asset of result.assets) {
        if (isImagePickerCacheFile(asset.uri, Paths.cache.uri))
          await removeTemporaryPhoto(asset.uri);
      }
    }
  }
}

async function prepareComposerMedia(
  assets: NonNullable<ImagePickerResult["assets"]>,
  remainingSlots: number,
  maxVideoBytes: number | undefined,
) {
  const attachments: DraftComposerAttachment[] = [];
  let error: string | null = null;

  for (const asset of assets) {
    if (attachments.length >= remainingSlots) {
      error = m(
        msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
      );
      break;
    }
    const mimeType = asset.mimeType?.toLowerCase();
    if (asset.type === "video" || mimeType?.startsWith("video/")) {
      if (maxVideoBytes === undefined) {
        error = m(msg("Video attachments are unavailable here."));
        continue;
      }
      try {
        const { File } = await import("expo-file-system");
        const file = new File(asset.uri);
        attachments.push(
          await createComposerFileAttachment({
            uri: asset.uri,
            name: asset.fileName?.trim() || file.name || "video",
            mimeType: mimeType || file.type || "application/octet-stream",
            sizeBytes: asset.fileSize ?? null,
            maxBytes: clampFileAttachmentUploadBytes(maxVideoBytes),
          }),
        );
      } catch (cause) {
        error =
          errorDisplayMessage(cause, m) ??
          m(msg`Could not read '${{ name: asset.fileName ?? "video" }}'.`);
      }
      continue;
    }
    if (asset.type !== "image" && !mimeType?.startsWith("image/")) {
      error = m(msg`Unsupported file type for '${{ name: asset.fileName ?? "image" }}'.`);
      continue;
    }

    const name = asset.fileName?.trim() || "image";
    // Android content streams can exceed their reported size; measure the file before loading bytes into JS.
    let sourceBytes: number | null = null;
    try {
      const { File } = await import("expo-file-system");
      sourceBytes = new File(asset.uri).size;
    } catch {
      sourceBytes = null;
    }
    // Pass through supported, under-cap originals unchanged to preserve transparency and animation.
    const originalMimeType =
      mimeType !== undefined &&
      isProviderSendTurnSupportedImageMimeType(mimeType) &&
      sourceBytes !== null &&
      sourceBytes > 0 &&
      sourceBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
        ? mimeType
        : null;

    let image: { sizeBytes: number; mimeType: string; name: string; uri: string };
    try {
      if (originalMimeType !== null) {
        const fitted = await fitComposerImageFile({
          uri: asset.uri,
          mimeType: originalMimeType,
        });
        image = {
          sizeBytes: fitted?.sizeBytes ?? sourceBytes!,
          mimeType: originalMimeType,
          name,
          uri: fitted?.uri ?? asset.uri,
        };
      } else {
        const rendered = await renderPhotoFile(asset.uri);
        image = {
          sizeBytes: rendered.sizeBytes,
          mimeType: "image/jpeg",
          name: /\.jpe?g$/i.test(name) ? name : `${name.replace(/\.[^.]+$/, "")}.jpg`,
          uri: rendered.uri,
        };
      }
    } catch {
      error = m(msg`Failed to read '${{ name }}'.`);
      continue;
    }

    try {
      if (image.sizeBytes <= 0 || image.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
        error = m(msg`'${{ name }}' exceeds the 10 MB attachment limit.`);
        continue;
      }
      const fileUri = await persistComposerAttachmentFile(
        image.uri,
        image.name,
        PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      );
      attachments.push(
        await ownedComposerImageAttachment({ fileUri, name: image.name, mimeType: image.mimeType }),
      );
    } catch (cause) {
      error = errorDisplayMessage(cause, m) ?? m(msg`Failed to read '${{ name }}'.`);
    } finally {
      if (image.uri !== asset.uri) await removeTemporaryPhoto(image.uri);
    }
  }

  return {
    attachments,
    error,
  };
}

function mimeTypeFromUri(uri: string): string {
  const ext = uri.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "heic":
      return "image/heic";
    default:
      return "image/png";
  }
}

function isOwnedPastedImageUri(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:") {
      return false;
    }
    const segments = url.pathname.split("/").filter(Boolean);
    return segments.at(-2) === OWNED_PASTED_IMAGE_DIRECTORY;
  } catch {
    return false;
  }
}

/** Leave out existingCount when the draft store caps after its duplicate check. */
export async function convertPastedImagesToAttachments(input: {
  readonly uris: ReadonlyArray<string>;
  readonly existingCount?: number;
  readonly previewNames?: ReadonlyArray<string>;
}): Promise<{
  readonly attachments: ReadonlyArray<DraftComposerImageAttachment>;
  readonly error: string | null;
}> {
  // The purged cache holds the pastes; one going to the background mid-conversion must not
  // delete a paste before it is read.
  const releases = input.uris.map((uri) =>
    isOwnedPastedImageUri(uri) ? holdWhileInUse(uri) : undefined,
  );
  try {
    return await convertHeldPastedImages(input);
  } finally {
    for (const release of releases) release?.();
  }
}

async function convertHeldPastedImages(input: {
  readonly uris: ReadonlyArray<string>;
  readonly existingCount?: number;
  readonly previewNames?: ReadonlyArray<string>;
}): Promise<{
  readonly attachments: ReadonlyArray<DraftComposerImageAttachment>;
  readonly error: string | null;
}> {
  const { File } = await import("expo-file-system");
  const remainingSlots =
    input.existingCount === undefined
      ? Number.POSITIVE_INFINITY
      : PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount;
  const attachments: DraftComposerImageAttachment[] = [];
  let error: string | null = null;

  for (const [index, uri] of input.uris.entries()) {
    const temporaryUris = isOwnedPastedImageUri(uri) ? [uri] : [];
    try {
      if (index >= Math.max(0, remainingSlots)) {
        continue;
      }
      const file = new File(uri);
      const reportedMimeType = file.type;
      const originalName = input.previewNames?.[index];
      const previewBase64 = originalName === undefined ? undefined : await file.base64();
      const sourceMimeType =
        previewBase64 !== undefined
          ? (imageMimeTypeFromBytes(
              Uint8Array.from(atob(previewBase64.slice(0, 16)), (byte) => byte.charCodeAt(0)),
            ) ?? "image/*")
          : reportedMimeType?.startsWith("image/")
            ? reportedMimeType
            : mimeTypeFromUri(uri);
      let mimeType = isProviderSendTurnSupportedImageMimeType(sourceMimeType)
        ? sourceMimeType
        : "image/jpeg";
      const rendered = mimeType === sourceMimeType ? null : await renderPhoto(uri);
      const pastedBase64 = rendered?.base64 ?? previewBase64 ?? (await file.base64());
      const fitted = rendered ?? (await fitComposerImage({ uri, mimeType, base64: pastedBase64 }));
      if (fitted !== null) {
        temporaryUris.push(fitted.uri);
      }
      let base64 = fitted?.base64 ?? pastedBase64;
      let sourceUri = fitted?.uri ?? uri;
      if (
        rendered === null &&
        estimateBase64ByteSize(base64) > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      ) {
        const jpeg = await renderPhoto(uri);
        temporaryUris.push(jpeg.uri);
        mimeType = "image/jpeg";
        base64 = jpeg.base64;
        sourceUri = jpeg.uri;
      }
      const sizeBytes = estimateBase64ByteSize(base64);
      if (sizeBytes <= 0 || sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
        error =
          sizeBytes > 0
            ? m(msg("A pasted image exceeds the 10 MB attachment limit."))
            : m(msg("Could not read a pasted image."));
        continue;
      }
      const extension = mimeType.split("/")[1] ?? "png";
      const name = originalName
        ? mimeType === sourceMimeType
          ? originalName
          : `${originalName.replace(/\.[^.]+$/, "")}.${extension}`
        : `pasted-image.${extension}`;
      const { CryptoDigestAlgorithm, digestStringAsync } = await import("expo-crypto");
      const contentDigest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, base64);
      const fileUri = await persistComposerAttachmentFile(
        sourceUri,
        name,
        PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      );
      attachments.push(
        await ownedComposerImageAttachment({ fileUri, name, mimeType, contentDigest }),
      );
    } catch (cause) {
      console.warn("Failed to read pasted image", uri, cause);
      error = m(msg("Could not read a pasted image."));
    } finally {
      for (const temporaryUri of temporaryUris) {
        try {
          const file = new File(temporaryUri);
          if (file.exists) {
            file.delete();
          }
        } catch (error) {
          console.warn("Failed to remove temporary pasted image", temporaryUri, error);
        }
      }
    }
  }

  return { attachments, error };
}
