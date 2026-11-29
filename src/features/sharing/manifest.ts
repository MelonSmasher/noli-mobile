/*
 * A share as the iOS extension or the Android intent handler wrote it:
 * `manifest.json` beside the copied files, in one
 * directory named by the share's id. The manifest comes from another
 * process, so it is parsed strictly; anything unexpected discards the share.
 */

export type ShareEntry =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "url"; readonly url: string }
  | {
      readonly kind: "file";
      /** The copy's name inside the share directory. */
      readonly file: string;
      /** The name the sharing app gave it, for display. */
      readonly name: string;
      readonly mimeType: string | null;
      readonly bytes: number | null;
    }
  /** Something the extension saw but could not copy: listed as rejected, never dropped silently. */
  | {
      readonly kind: "unreadable";
      readonly name: string;
      readonly reason: "too_large" | "too_long" | "gone" | null;
    };

export interface ShareManifest {
  readonly version: 1;
  readonly id: string;
  readonly createdMs: number;
  readonly items: readonly ShareEntry[];
}

export const MANIFEST = "manifest.json";
/**
 * Text one share item may carry (UTF-16 code units, as the extension counts
 * it). Longer text is listed as left out, never cut and never a reason to
 * drop the rest of the share.
 */
export const MAX_SHARE_TEXT = 1024 * 1024;
const MAX_ITEMS = 32;
export const SHARE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Copies are named by position and extension (`3.heic`), never by the sharing app. */
export const SHARE_FILE = /^[0-9]{1,2}(?:\.[a-z0-9]{1,10})?$/;

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

function entry(value: unknown): ShareEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const item = value as Record<string, unknown>;
  switch (item.kind) {
    case "text": {
      if (typeof item.text !== "string" || item.text === "") return null;
      return item.text.length > MAX_SHARE_TEXT
        ? { kind: "unreadable", name: "Shared text", reason: "too_long" }
        : { kind: "text", text: item.text };
    }
    case "url": {
      const url = text(item.url, 8192);
      return url && /^[a-z][a-z0-9+.-]*:/i.test(url) ? { kind: "url", url } : null;
    }
    case "file": {
      const file = text(item.file, 16);
      const name = text(item.name, 512);
      if (!file || !SHARE_FILE.test(file) || !name) return null;
      const mimeType = item.mimeType === undefined ? null : text(item.mimeType, 255);
      const bytes =
        typeof item.bytes === "number" && Number.isSafeInteger(item.bytes) && item.bytes >= 0
          ? item.bytes
          : null;
      if (item.mimeType !== undefined && mimeType === null) return null;
      return { kind: "file", file, name, mimeType, bytes };
    }
    case "unreadable": {
      const name = text(item.name, 512) ?? "File";
      const reason =
        item.reason === "too_large" || item.reason === "too_long" || item.reason === "gone"
          ? item.reason
          : null;
      return { kind: "unreadable", name, reason };
    }
    default:
      return null;
  }
}

/** The manifest in `json`, or `null` when it isn't one this app writes. */
export function parseManifest(json: string): ShareManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const manifest = value as Record<string, unknown>;
  if (manifest.version !== 1) return null;
  if (typeof manifest.id !== "string" || !SHARE_ID.test(manifest.id)) return null;
  if (typeof manifest.createdMs !== "number" || !Number.isFinite(manifest.createdMs)) return null;
  if (!Array.isArray(manifest.items) || manifest.items.length === 0) return null;
  if (manifest.items.length > MAX_ITEMS) return null;
  const items: ShareEntry[] = [];
  const files = new Set<string>();
  for (const raw of manifest.items) {
    const parsed = entry(raw);
    if (!parsed) return null;
    if (parsed.kind === "file") {
      if (files.has(parsed.file)) return null;
      files.add(parsed.file);
    }
    items.push(parsed);
  }
  return { version: 1, id: manifest.id, createdMs: manifest.createdMs, items };
}
