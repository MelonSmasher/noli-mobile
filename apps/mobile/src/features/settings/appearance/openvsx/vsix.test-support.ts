import { strToU8, zipSync, type Zippable } from "fflate";

import type { ThemeListing } from "./core";
import type { OpenVsxPlatform, PlatformResponse } from "./io";

export const API = "https://open-vsx.org/api";
export const CONTENT = "https://openvsx.eclipsecontent.org";

export function listingFor(namespace: string, name: string, version = "1.0.0"): ThemeListing {
  const base = `${API}/${namespace}/${name}/${version}/file`;
  return {
    id: `${namespace}.${name}`,
    name,
    publisher: namespace,
    description: "",
    version,
    license: "MIT",
    downloads: 0,
    icon: null,
    vsix: `${base}/${namespace}.${name}-${version}.vsix`,
    sha256: `${base}/${namespace}.${name}-${version}.sha256`,
    variants: [],
  };
}

export const json = (value: unknown) => strToU8(JSON.stringify(value));

/** A .vsix: `files` are paths inside `extension/`. */
export function vsix(files: Record<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const entries: Zippable = { "extension/README.md": strToU8("not unpacked") };
  for (const [file, bytes] of Object.entries(files)) entries[`extension/${file}`] = bytes;
  return zipSync(entries).slice();
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the fake network answers for one URL. */
export interface Served {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** Body chunks, streamed one per read. */
  readonly chunks: readonly Uint8Array[];
  /** Content-Length sent; omitted means none. */
  readonly length?: number;
}

export const served = (
  bytes: Uint8Array,
  length: number | undefined = bytes.byteLength,
  headers: Readonly<Record<string, string>> = {},
): Served => ({ chunks: [bytes], length, headers });

export const redirect = (location: string): Served => ({
  status: 302,
  headers: { location },
  chunks: [],
});

/** The fake network and what it saw. */
export interface FakeNetwork {
  readonly platform: OpenVsxPlatform;
  readonly requested: readonly string[];
  readonly inits: readonly Parameters<OpenVsxPlatform["fetch"]>[1][];
  /** Body chunks handed out so far. */
  readonly pulled: number;
}

/**
 * The platform as `expo/fetch` behaves with `redirect: "manual"`: `route(url)` answers each
 * request, a 3xx comes back as it is, and `undefined` is a network failure. Timers are the global
 * (fake or real) ones; hashing is Node's WebCrypto.
 */
export function fakeNetwork(route: (url: string) => Served | undefined): FakeNetwork {
  const requested: string[] = [];
  const inits: Parameters<OpenVsxPlatform["fetch"]>[1][] = [];
  let pulled = 0;
  const platform: OpenVsxPlatform = {
    fetch: async (url, init) => {
      requested.push(url);
      inits.push(init);
      init.signal.throwIfAborted();
      const answer = route(url);
      if (!answer) throw new TypeError("Network request failed");
      const chunks = [...answer.chunks];
      // Like a native body, an aborted request fails its pending and later reads.
      const body = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            init.signal.addEventListener("abort", () => controller.error(init.signal.reason), {
              once: true,
            });
          },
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
      const headers = new Headers(answer.headers);
      if (answer.length !== undefined) headers.set("content-length", String(answer.length));
      return new Response(body, {
        status: answer.status ?? 200,
        headers,
      }) as unknown as PlatformResponse;
    },
    sha256: (bytes) => crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  return {
    platform,
    requested,
    inits,
    get pulled() {
      return pulled;
    },
  };
}

/**
 * Serves one listing's package and checksum. `checksum` defaults to the package's real SHA-256
 * in Open VSX's format.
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
