import type { SharePayload } from "expo-sharing";

/**
 * The share extension's queue (plugins/share-extension/ShareIntoViewController.swift): each share
 * is `Shares-v2/<id>/` in the App Group, with its files and a `manifest.json` written last, so a
 * folder with a manifest is whole. This turns a manifest into the payloads expo-sharing would give.
 */
interface ManifestItem {
  readonly kind?: unknown;
  readonly text?: unknown;
  readonly url?: unknown;
  readonly file?: unknown;
  readonly name?: unknown;
  readonly mimeType?: unknown;
}

const isPlainFileName = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\");

function fileShareType(mimeType: string | undefined): SharePayload["shareType"] {
  if (mimeType?.startsWith("image/")) return "image";
  if (mimeType?.startsWith("video/")) return "video";
  if (mimeType?.startsWith("audio/")) return "audio";
  return "file";
}

/** When the share was made, for taking the oldest first; null when the manifest is not one. */
export function queuedShareCreatedMs(manifestJson: string): number | null {
  try {
    const manifest = JSON.parse(manifestJson) as { readonly createdMs?: unknown };
    return typeof manifest.createdMs === "number" ? manifest.createdMs : null;
  } catch {
    return null;
  }
}

/**
 * The payloads of one queued share, whose folder is `directoryUri` (with a trailing slash or not).
 * Items the extension could not copy are left out. Null when the manifest cannot be read.
 */
export function queuedSharePayloads(
  manifestJson: string,
  directoryUri: string,
): ReadonlyArray<SharePayload> | null {
  let manifest: { readonly version?: unknown; readonly items?: unknown };
  try {
    manifest = JSON.parse(manifestJson) as typeof manifest;
  } catch {
    return null;
  }
  if (manifest.version !== 1 || !Array.isArray(manifest.items)) return null;
  const base = directoryUri.replace(/\/+$/, "");
  return (manifest.items as ReadonlyArray<ManifestItem>).flatMap((item): SharePayload[] => {
    if (item.kind === "text" && typeof item.text === "string" && item.text !== "") {
      return [{ shareType: "text", value: item.text, mimeType: "text/plain" }];
    }
    if (item.kind === "url" && typeof item.url === "string" && item.url !== "") {
      return [{ shareType: "url", value: item.url, mimeType: "text/plain" }];
    }
    if (item.kind === "file" && typeof item.file === "string" && isPlainFileName(item.file)) {
      const mimeType = typeof item.mimeType === "string" ? item.mimeType : undefined;
      return [
        {
          shareType: fileShareType(mimeType),
          value: `${base}/${encodeURIComponent(item.file)}`,
          ...(mimeType ? { mimeType } : {}),
          // The name the sending app gave it; the share model names the attachment by it.
          ...(typeof item.name === "string" ? { originalName: item.name } : {}),
        } as SharePayload,
      ];
    }
    return [];
  });
}
