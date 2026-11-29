import { File, ImageManipulator, SaveFormat } from "../native-io";
import { IMAGE_DIMENSIONS_HEADER_BYTES, readImageDimensions } from "./dimensions";

/*
 * Image fitting (following T3 `composerImageFit.ts` and
 * `imageAttachmentSize.ts`): a PNG or JPEG whose long edge exceeds 2000 px
 * is decoded, downscaled to 2000 px and re-encoded natively (JPEG at quality
 * 0.85; PNG stays PNG); a HEIC/HEIF photo is rendered to JPEG; every other
 * image (PNG/JPEG within 2000 px, GIF, WebP) is kept byte for byte, with only
 * its header read. Noli's size limits are checked afterwards (`limits.ts`).
 */

export const IMAGE_MAX_EDGE = 2000;
export const JPEG_QUALITY = 0.85;
const HEIC_TYPES = ["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"];

const EXTENSION_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};

/** Lower-cased MIME type, `jpg` spelled `jpeg`, inferred from the name when missing. */
export function normalizeImageType(mimeType: string | null | undefined, name: string): string {
  const type = (mimeType ?? "").toLowerCase();
  if (type === "image/jpg") return "image/jpeg";
  if (type && type !== "application/octet-stream") return type;
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  return EXTENSION_TYPES[extension] ?? (type || "application/octet-stream");
}

export function isHeic(mimeType: string): boolean {
  return HEIC_TYPES.includes(mimeType);
}

export type FitPlan =
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "encode";
      readonly format: "jpeg" | "png";
      /** Target size, or `null` to keep the decoded size. */
      readonly size: { readonly width: number; readonly height: number } | null;
      readonly quality: number;
    };

/** T3 `fitImageAttachmentSize`: the long edge scaled to 2000 px, or `null` when it fits. */
export function fittedSize(size: {
  width: number;
  height: number;
}): { width: number; height: number } | null {
  const longest = Math.max(size.width, size.height);
  if (longest <= IMAGE_MAX_EDGE) return null;
  const scale = IMAGE_MAX_EDGE / longest;
  return {
    width: Math.max(1, Math.min(IMAGE_MAX_EDGE, Math.round(size.width * scale))),
    height: Math.max(1, Math.min(IMAGE_MAX_EDGE, Math.round(size.height * scale))),
  };
}

/** What happens to one picked image, before any pixels are decoded. */
export function planImageFit(image: {
  readonly mimeType: string;
  readonly width: number | null;
  readonly height: number | null;
}): FitPlan {
  if (isHeic(image.mimeType)) {
    const size =
      image.width && image.height ? fittedSize({ width: image.width, height: image.height }) : null;
    return { kind: "encode", format: "jpeg", size, quality: JPEG_QUALITY };
  }
  if (image.mimeType !== "image/png" && image.mimeType !== "image/jpeg")
    return { kind: "unchanged" };
  if (!image.width || !image.height) return { kind: "unchanged" };
  const size = fittedSize({ width: image.width, height: image.height });
  if (!size) return { kind: "unchanged" };
  return {
    kind: "encode",
    format: image.mimeType === "image/png" ? "png" : "jpeg",
    size,
    quality: JPEG_QUALITY,
  };
}

/** An image ready for the draft, with what the user sees before sending. */
export interface FittedImage {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly width: number | null;
  readonly height: number | null;
  /** Re-encoded (resized or converted); originals keep their bytes and metadata. */
  readonly changed: boolean;
}

export interface PickedImage {
  /** A local file or data: URI the native renderer can read. */
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string | null;
  /** Bytes already in memory (a paste); otherwise read from `uri`. */
  readonly bytes?: Uint8Array;
  /** Size the picker reported; used when the header cannot be read (HEIC). */
  readonly width?: number | null;
  readonly height?: number | null;
}

function renamed(name: string, format: "jpeg" | "png"): string {
  const base = name.replace(/\.[^./]+$/, "") || "image";
  return `${base}.${format === "png" ? "png" : "jpg"}`;
}

async function readHeader(image: PickedImage): Promise<Uint8Array> {
  if (image.bytes) return image.bytes.subarray(0, IMAGE_DIMENSIONS_HEADER_BYTES);
  const handle = new File(image.uri).open();
  try {
    // readBytes is async (expo-file-system 58): it must finish before the
    // handle closes, or the native read runs on a closed handle and throws.
    return await handle.readBytes(IMAGE_DIMENSIONS_HEADER_BYTES);
  } finally {
    handle.close();
  }
}

async function encode(
  image: PickedImage,
  plan: Extract<FitPlan, { kind: "encode" }>,
  mimeType: string,
): Promise<FittedImage> {
  let rendered = await ImageManipulator.manipulate(image.uri).renderAsync();
  try {
    // HEIC sizes are only known once decoded.
    const size = plan.size ?? fittedSize(rendered);
    if (size) {
      const resized = await ImageManipulator.manipulate(rendered).resize(size).renderAsync();
      rendered.release();
      rendered = resized;
    }
    const saved = await rendered.saveAsync({
      format: plan.format === "png" ? SaveFormat.PNG : SaveFormat.JPEG,
      compress: plan.quality,
      base64: false,
    });
    const output = new File(saved.uri);
    const bytes = await output.bytes();
    try {
      output.delete();
    } catch {
      // The renderer's cache file; the OS clears its cache directory.
    }
    return {
      // Only a HEIC photo changes format; resized PNG/JPEG keep their names.
      name: isHeic(mimeType) ? renamed(image.name, plan.format) : image.name,
      mimeType: plan.format === "png" ? "image/png" : "image/jpeg",
      bytes,
      width: saved.width,
      height: saved.height,
      changed: true,
    };
  } finally {
    rendered.release();
  }
}

/** Applies the image-fitting rules to one picked image. */
export async function fitImage(image: PickedImage): Promise<FittedImage> {
  const mimeType = normalizeImageType(image.mimeType, image.name);
  const header = isHeic(mimeType) ? null : readImageDimensions(await readHeader(image));
  const width = header?.width ?? image.width ?? null;
  const height = header?.height ?? image.height ?? null;
  const plan = planImageFit({ mimeType, width, height });
  if (plan.kind === "encode") return encode(image, plan, mimeType);
  const bytes = image.bytes ?? (await new File(image.uri).bytes());
  return { name: image.name, mimeType, bytes, width, height, changed: false };
}
