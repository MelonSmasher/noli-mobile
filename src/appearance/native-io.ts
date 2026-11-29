import type { OpenVsxResponse } from "@melonsmasher/noli-presentation/themes";
import { CryptoDigestAlgorithm, digest, randomUUID } from "expo-crypto";
import { File, FileMode, Paths } from "expo-file-system";
import { fetch } from "expo/fetch";

import type { CacheFile, OpenVsxIo } from "./openvsx-host";
import { MAX_SAVED_BYTES, SavedAppearanceTooLarge, type TextFile } from "./store";

interface NativeCacheFile extends CacheFile {
  readonly file: File;
}

function cacheFile(file: File): NativeCacheFile {
  return {
    file,
    get exists() {
      return file.exists;
    },
    get size() {
      return file.size;
    },
    bytes: () => file.bytes(),
    delete: () => file.delete(),
  };
}

/** Every Open VSX request starts on its API host (the core's `trusted` URLs). */
const API_HOST = "open-vsx.org";
/**
 * Open VSX answers file requests (package, checksum, manifest, icon) with a
 * 302 to its content host, so a redirect may go to either host.
 */
const REDIRECT_HOSTS: readonly string[] = [API_HOST, "openvsx.eclipsecontent.org"];
/** Open VSX needs one hop; a few more allow for a host move. */
export const MAX_REDIRECTS = 3;
/** Listing icons render from memory, so they are capped like the JSON. */
export const MAX_ICON_BYTES = 256 * 1024;
const ICON_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

function onHost(url: URL, hosts: readonly string[]): boolean {
  return (
    url.protocol === "https:" &&
    hosts.includes(url.hostname) &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
  );
}

/** Drops a body nobody will read, so its connection is released. */
async function discard(response: Response) {
  try {
    await response.body?.cancel();
  } catch {
    // Already closed or failed; nothing left to release.
  }
}

/**
 * GET with every redirect hop checked before it is requested. The native
 * clients (OkHttp, URLSession) follow redirects without asking, so they run
 * with `redirect: "manual"` and each `Location` is followed here only when it
 * is https on an Open VSX host, at most MAX_REDIRECTS times. Any other
 * redirect is returned as it came: a 3xx is not `ok`, so the caller reports
 * the file as unavailable and nothing off-host is requested.
 */
export async function openVsxFetch(url: string, signal: AbortSignal): Promise<Response> {
  let target = new URL(url);
  if (!onHost(target, [API_HOST])) throw new Error(`Refused a request outside ${API_HOST}.`);
  for (let hop = 0; ; hop += 1) {
    const response = await fetch(target.href, { signal, redirect: "manual" });
    if (response.status < 300 || response.status > 399) return response;
    const location = response.headers.get("location");
    let next: URL | null = null;
    try {
      next = location === null ? null : new URL(location, target);
    } catch {
      next = null;
    }
    await discard(response);
    if (hop === MAX_REDIRECTS || next === null || !onHost(next, REDIRECT_HOSTS)) return response;
    target = next;
  }
}

/** Reads a body whole, or null once it passes `limit` bytes. */
async function readUpTo(response: Response, limit: number): Promise<Uint8Array | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Expo's I/O for the Open VSX adapter: `expo/fetch` (streamed bodies, abort,
 * checked redirects) for every request, the package streamed into a file in
 * the cache directory with expo-file-system, and expo-crypto SHA-256.
 */
export const nativeOpenVsxIo: OpenVsxIo<NativeCacheFile> = {
  fetch: async (url, { signal }) => (await openVsxFetch(url, signal)) as OpenVsxResponse,
  cacheFile: () => cacheFile(new File(Paths.cache, `openvsx-${randomUUID()}.vsix`)),
  download: async (url, { file }, { signal, onProgress }) => {
    const response = await openVsxFetch(url, signal);
    if (!response.ok || !response.body) {
      await discard(response);
      return { ok: false };
    }
    const header = response.headers.get("content-length");
    const declared = header === null ? NaN : Number(header);
    const totalBytes = Number.isSafeInteger(declared) && declared >= 0 ? declared : -1;
    const reader = response.body.getReader();
    file.create({ overwrite: true });
    const handle = file.open(FileMode.WriteOnly);
    try {
      let bytesWritten = 0;
      let finished = false;
      onProgress({ bytesWritten, totalBytes });
      // The adapter stops a download over the cap by aborting from onProgress.
      while (!finished && !signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done) {
          finished = true;
        } else {
          await handle.writeBytes(chunk.value);
          bytesWritten += chunk.value.byteLength;
          onProgress({ bytesWritten, totalBytes });
        }
      }
      if (signal.aborted) throw signal.reason ?? new Error("Aborted");
      return { ok: true };
    } catch (cause) {
      await reader.cancel().catch(() => undefined);
      throw cause;
    } finally {
      handle.close();
    }
  },
  icon: async (url, signal) => {
    const response = await openVsxFetch(url, signal);
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (
      !response.ok ||
      !type ||
      !ICON_TYPES.includes(type) ||
      Number(response.headers.get("content-length")) > MAX_ICON_BYTES
    ) {
      await discard(response);
      return null;
    }
    const bytes = await readUpTo(response, MAX_ICON_BYTES);
    return bytes && bytes.byteLength > 0 ? `data:${type};base64,${base64(bytes)}` : null;
  },
  // The core hands over ArrayBuffer-backed bytes (fflate output, fetch bodies).
  sha256: (bytes) => digest(CryptoDigestAlgorithm.SHA256, bytes as Uint8Array<ArrayBuffer>),
};

/**
 * `appearance.json` in the app's document directory. Writes go to a sibling
 * file first and replace the old one in a single move. A file over the store's
 * cap is not read into memory at all.
 */
export const appearanceFile: TextFile = {
  read: () => {
    const file = new File(Paths.document, "appearance.json");
    if (!file.exists) return null;
    if (file.size > MAX_SAVED_BYTES) throw new SavedAppearanceTooLarge(file.size);
    return file.textSync();
  },
  write: (text) => {
    const next = new File(Paths.document, "appearance.json.next");
    next.writeSync(text);
    next.moveSync(new File(Paths.document, "appearance.json"), { overwrite: true });
  },
};
