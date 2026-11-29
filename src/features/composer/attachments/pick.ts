import {
  IMAGE_TYPES,
  readWholeFile,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";

import { Clipboard, DocumentPicker, File, ImagePicker } from "../native-io";
import { fitImage, isHeic, normalizeImageType, type FittedImage } from "./fit";
import { TOO_MANY_IMAGES } from "./limits";

/*
 * The composer's sources of attachments: the photo library, the camera, the
 * document picker (desktop's whole-file encoder for non-images) and an image
 * on the clipboard. Each returns fitted images and file context references
 * plus the visible reason for anything it refused; nothing is dropped
 * silently.
 */

export type AttachSource = "library" | "camera" | "documents" | "paste";

export interface PickResult {
  readonly images: readonly FittedImage[];
  readonly references: readonly ContextReference[];
  readonly errors: readonly string[];
}

const NOTHING: PickResult = { images: [], references: [], errors: [] };

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

async function fitAll(
  assets: readonly {
    uri: string;
    name: string;
    mimeType: string | null;
    width?: number | null;
    height?: number | null;
    bytes?: Uint8Array;
  }[],
): Promise<PickResult> {
  const images: FittedImage[] = [];
  const errors: string[] = [];
  for (const asset of assets) {
    try {
      images.push(await fitImage(asset));
    } catch (error) {
      errors.push(message(error, `${asset.name}: the image cannot be decoded.`));
    }
  }
  return { images, references: [], errors };
}

function assetName(asset: ImagePicker.ImagePickerAsset, fallback: string): string {
  return asset.fileName?.trim() || asset.uri.split("/").at(-1) || fallback;
}

/** Photo library or camera; `remaining` image slots left in the draft. */
export async function pickImages(
  source: "library" | "camera",
  remaining: number,
): Promise<PickResult> {
  // expo-image-picker treats selectionLimit 0 as unlimited, so refuse first.
  if (remaining <= 0) return { ...NOTHING, errors: [TOO_MANY_IMAGES] };
  let result: ImagePicker.ImagePickerResult;
  try {
    if (source === "camera") {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted)
        return {
          ...NOTHING,
          errors: [
            "Camera access is off for Noli. Allow it in Settings to take a photo for a message.",
          ],
        };
      result = await ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        quality: 1,
        base64: false,
        exif: false,
      });
    } else {
      result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: remaining,
        quality: 1,
        base64: false,
        exif: false,
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
      });
    }
  } catch (error) {
    return { ...NOTHING, errors: [message(error, "Could not open the photo library.")] };
  }
  if (result.canceled) return NOTHING;
  // The whole batch is refused, never cut short (desktop `validateDraftFiles`).
  if (result.assets.length > remaining) return { ...NOTHING, errors: [TOO_MANY_IMAGES] };
  return fitAll(
    result.assets.map((asset) => ({
      uri: asset.uri,
      name: assetName(asset, "image"),
      mimeType: asset.mimeType ?? null,
      width: asset.width,
      height: asset.height,
    })),
  );
}

/**
 * Files: images go the image lane, anything else through desktop's whole-file
 * encoder. A selection with more images than `remaining` slots is refused
 * whole before any image is decoded (desktop `validateDraftFiles`).
 */
export async function pickDocuments(remaining: number): Promise<PickResult> {
  let result: DocumentPicker.DocumentPickerResult;
  try {
    result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  } catch (error) {
    return { ...NOTHING, errors: [message(error, "Could not open the file picker.")] };
  }
  if (result.canceled) return NOTHING;
  const typed = result.assets.map((asset) => {
    const name = asset.name?.trim() || "file";
    const type = normalizeImageType(asset.mimeType, name);
    return { asset, name, type, image: IMAGE_TYPES.includes(type) || isHeic(type) };
  });
  if (typed.filter((entry) => entry.image).length > remaining)
    return { ...NOTHING, errors: [TOO_MANY_IMAGES] };
  const images: FittedImage[] = [];
  const references: ContextReference[] = [];
  const errors: string[] = [];
  for (const { asset, name, type, image } of typed) {
    if (image) {
      const fitted = await fitAll([{ uri: asset.uri, name, mimeType: type }]);
      images.push(...fitted.images);
      errors.push(...fitted.errors);
      continue;
    }
    try {
      const file = new File(asset.uri);
      references.push(
        await readWholeFile({
          name,
          // Unsupported image/* types get the package's image refusal.
          type: asset.mimeType ?? "application/octet-stream",
          size: asset.size ?? file.size,
          arrayBuffer: async () => (await file.bytes()).buffer as ArrayBuffer,
        }),
      );
    } catch (error) {
      errors.push(message(error, `Could not read ${name}.`));
    }
  }
  return { images, references, errors };
}

function dataUriBytes(uri: string): Uint8Array {
  const raw = atob(uri.slice(uri.indexOf(",") + 1));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

/** An image on the clipboard (desktop names it "Clipboard image"). */
export async function pasteImage(remaining: number): Promise<PickResult> {
  try {
    if (!(await Clipboard.hasImageAsync()))
      return { ...NOTHING, errors: ["There is no image on the clipboard."] };
    if (remaining <= 0) return { ...NOTHING, errors: [TOO_MANY_IMAGES] };
    const image = await Clipboard.getImageAsync({ format: "png" });
    if (!image) return { ...NOTHING, errors: ["Could not read the image on the clipboard."] };
    return await fitAll([
      {
        uri: image.data,
        name: "Clipboard image",
        mimeType: "image/png",
        bytes: dataUriBytes(image.data),
        width: image.size.width,
        height: image.size.height,
      },
    ]);
  } catch (error) {
    return { ...NOTHING, errors: [message(error, "Could not read the clipboard.")] };
  }
}
