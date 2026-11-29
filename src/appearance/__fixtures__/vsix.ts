import { webcrypto } from "node:crypto";

import type { ThemeListing } from "@melonsmasher/noli-presentation/themes";
import { strToU8, zipSync, type Zippable } from "fflate";

import type { CacheFile, DownloadProgress, OpenVsxIo } from "../openvsx-host";

export const API = "https://open-vsx.org/api";

export function listingFor(namespace: string, name: string, version = "1.0.0"): ThemeListing {
  const base = `${API}/${namespace}/${name}/${version}/file`;
  return {
    id: `${namespace}.${name}`,
    name,
    publisher: namespace,
    description: "",
    version,
    downloads: 0,
    icon: null,
    vsix: `${base}/${namespace}.${name}-${version}.vsix`,
    sha256: `${base}/${namespace}.${name}-${version}.sha256`,
    variants: [],
  };
}

export const json = (value: unknown) => strToU8(JSON.stringify(value));

/** A .vsix: `files` are paths inside `extension/`; ArrayBuffer-backed like a fetch body. */
export function vsix(files: Record<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const entries: Zippable = { "extension/README.md": strToU8("not unpacked") };
  for (const [file, bytes] of Object.entries(files)) entries[`extension/${file}`] = bytes;
  return zipSync(entries).slice();
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await webcrypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the fake registry answers for one URL. */
export interface Served {
  readonly status?: number;
  /** Body chunks, streamed (fetch) or written in turn (download). */
  readonly chunks: readonly Uint8Array[];
  /** Content-Length sent; omitted means none. */
  readonly length?: number;
}

export const served = (
  bytes: Uint8Array,
  length: number | undefined = bytes.byteLength,
): Served => ({
  chunks: [bytes],
  length,
});

/** A cache file in memory; the registry records every one ever created. */
class MemoryCacheFile implements CacheFile {
  chunks: Uint8Array[] | null = null;
  get exists() {
    return this.chunks !== null;
  }
  get size() {
    return (this.chunks ?? []).reduce((sum, chunk) => sum + chunk.byteLength, 0);
  }
  async bytes() {
    const out = new Uint8Array(this.size);
    let offset = 0;
    for (const chunk of this.chunks ?? []) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
  delete() {
    if (!this.chunks) throw new Error("no such file");
    this.chunks = null;
  }
}

/** The fake registry and what it saw. */
export interface FakeOpenVsx {
  readonly io: OpenVsxIo<CacheFile>;
  readonly requested: readonly string[];
  /** Every cache file the host created, deleted or not. */
  readonly files: readonly CacheFile[];
  readonly progress: readonly DownloadProgress[];
  /** Body chunks handed out so far, by fetch or download. */
  readonly pulled: number;
}

/**
 * An injected Open VSX: `route(url)` answers each request; network failure is
 * `undefined`. Records requests, progress and cache files so tests can check
 * aborts and clean-up.
 */
export function fakeOpenVsx(route: (url: string) => Served | undefined): FakeOpenVsx {
  const requested: string[] = [];
  const files: MemoryCacheFile[] = [];
  const progress: DownloadProgress[] = [];
  let pulled = 0;
  const io: OpenVsxIo<MemoryCacheFile> = {
    fetch: async (url, { signal }) => {
      requested.push(url);
      signal.throwIfAborted();
      const answer = route(url);
      if (!answer) throw new TypeError("Network request failed");
      const chunks = [...answer.chunks];
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            const chunk = chunks.shift();
            if (chunk) {
              pulled += 1;
              controller.enqueue(chunk);
            } else controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const headers = new Headers();
      if (answer.length !== undefined) headers.set("content-length", String(answer.length));
      return new Response(body as unknown as BodyInit, { status: answer.status ?? 200, headers });
    },
    cacheFile: () => {
      const file = new MemoryCacheFile();
      files.push(file);
      return file;
    },
    download: async (url, file, { signal, onProgress }) => {
      requested.push(url);
      signal.throwIfAborted();
      const answer = route(url);
      if (!answer) throw new TypeError("Unable to download a file: offline");
      if ((answer.status ?? 200) >= 300) return { ok: false };
      // Android writes into the destination as it goes, so a partial file can be left behind.
      file.chunks = [];
      for (const chunk of answer.chunks) {
        await Promise.resolve();
        signal.throwIfAborted();
        file.chunks.push(chunk);
        pulled += 1;
        const event = { bytesWritten: file.size, totalBytes: answer.length ?? -1 };
        progress.push(event);
        onProgress(event);
      }
      signal.throwIfAborted();
      return { ok: true };
    },
    sha256: (bytes) => webcrypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
    // Listings here carry no icon; the native icon loader has its own tests.
    icon: async (url) => {
      requested.push(url);
      return null;
    },
  };
  return {
    io: io as OpenVsxIo<CacheFile>,
    requested,
    files,
    progress,
    get pulled() {
      return pulled;
    },
  };
}

/**
 * Serves one listing's package and checksum (and, for search, its manifest).
 * `checksum` defaults to the package's real SHA-256 in Open VSX's format.
 */
export async function packageRoute(
  listing: ThemeListing,
  pkg: Served,
  checksum?: string,
): Promise<(url: string) => Served | undefined> {
  const bytes = pkg.chunks.length === 1 ? pkg.chunks[0]! : new Uint8Array(0);
  const sum = checksum ?? `${await sha256Hex(bytes)}  ${listing.id}-${listing.version}.vsix\n`;
  return (url) =>
    url === listing.vsix ? pkg : url === listing.sha256 ? served(strToU8(sum)) : undefined;
}
