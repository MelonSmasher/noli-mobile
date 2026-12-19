// Carried from 0.1's src/appearance/{openvsx-host,native-io}.ts (PORT-PLAN.md §9.2). The package
// now stays in memory: nothing is written to the cache or document directories.
import { toBase64 } from "@exodus/bytes/base64.js";

import type { OpenVsxBody, OpenVsxHost, OpenVsxResponse } from "./core";
import { OpenVsxError } from "./errors";

/** Every Open VSX request starts on its API host (the core's `trusted` URLs). */
const API_HOST = "open-vsx.org";
/** Open VSX answers file requests with a 302 to its content host, so a hop may go to either. */
const REDIRECT_HOSTS: readonly string[] = [API_HOST, "openvsx.eclipsecontent.org"];
/** Open VSX needs one hop; a few more allow for a host move. */
export const MAX_REDIRECTS = 3;
/** Listing icons render from memory, so they are capped like the JSON. */
export const MAX_ICON_BYTES = 256 * 1024;
const ICON_TIMEOUT_MS = 10_000;

/** The part of a platform response the IO reads: a fetch `Response` has it. */
export interface PlatformResponse extends OpenVsxResponse {
  readonly status: number;
  /** Where the answer came from, and whether the client followed a redirect itself. */
  readonly url?: string;
  readonly redirected?: boolean;
}

/** What the IO needs from the platform (`expo/fetch`, expo-crypto, timers); tests inject a fake. */
export interface OpenVsxPlatform {
  fetch(
    url: string,
    init: { signal: AbortSignal; redirect: "manual"; credentials: "omit" },
  ): Promise<PlatformResponse>;
  sha256(bytes: Uint8Array): Promise<ArrayBuffer | Uint8Array>;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface OpenVsxIo {
  /** The core's host: every request through `openVsxFetch`. */
  readonly host: OpenVsxHost;
  /**
   * A listing icon as a data URI an Image can show without its own request, or null when it is
   * unavailable, too large or not a PNG, JPEG, GIF or WebP image.
   */
  icon(url: string, signal: AbortSignal): Promise<string | null>;
}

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
async function discard(body: OpenVsxBody | null) {
  try {
    await body?.getReader().cancel();
  } catch {
    // Already closed or failed; nothing left to release.
  }
}

/**
 * GET with every redirect hop checked before it is requested. The native clients (OkHttp,
 * URLSession) follow redirects without asking, so they run with `redirect: "manual"`, and each
 * `Location` is followed here only when it is https on an Open VSX host, at most MAX_REDIRECTS
 * times. Any other redirect comes back as it came: a 3xx is not `ok`, so nothing off-host is asked.
 */
function answeredFrom(url: string | undefined, target: URL): boolean {
  if (!url) return true;
  try {
    const answered = new URL(url);
    return answered.host === target.host && onHost(answered, REDIRECT_HOSTS);
  } catch {
    return false;
  }
}

export async function openVsxFetch(
  platform: OpenVsxPlatform,
  url: string,
  signal: AbortSignal,
): Promise<PlatformResponse> {
  let target = new URL(url);
  if (!onHost(target, [API_HOST])) {
    throw new OpenVsxError({ code: "destination", detail: target.host });
  }
  for (let hop = 0; ; hop += 1) {
    const response = await platform.fetch(target.href, {
      signal,
      redirect: "manual",
      credentials: "omit",
    });
    // A backstop should a native client ever follow a redirect despite `manual`: a final answer
    // marked redirected. Android marks an unfollowed 3xx redirected too, so a 3xx is handled below.
    const isRedirect = response.status >= 300 && response.status <= 399;
    if ((response.redirected === true && !isRedirect) || !answeredFrom(response.url, target)) {
      await discard(response.body);
      throw new OpenVsxError({ code: "destination", detail: response.url ?? "redirected" });
    }
    if (!isRedirect) return response;
    const location = response.headers.get("location");
    let next: URL | null = null;
    try {
      next = location === null ? null : new URL(location, target);
    } catch {
      next = null;
    }
    if (hop === MAX_REDIRECTS || next === null || !onHost(next, REDIRECT_HOSTS)) return response;
    await discard(response.body);
    target = next;
  }
}

/** Reads a body whole, or null once it passes `limit` bytes. */
async function readUpTo(body: OpenVsxBody, limit: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    length += next.value.byteLength;
    if (length > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The raster type the bytes are, whatever the server declared; SVG and HTML are not images here. */
export function rasterImageType(bytes: Uint8Array): string | null {
  const startsWith = (...signature: number[]) =>
    signature.every((byte, index) => bytes[index] === byte);
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (startsWith(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (startsWith(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (startsWith(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") {
    return "image/webp";
  }
  return null;
}

async function loadIcon(platform: OpenVsxPlatform, url: string, signal: AbortSignal) {
  const response = await openVsxFetch(platform, url, signal);
  const declared = Number(response.headers.get("content-length"));
  if (!response.ok || !response.body || declared > MAX_ICON_BYTES) {
    await discard(response.body);
    return null;
  }
  const bytes = await readUpTo(response.body, MAX_ICON_BYTES);
  const type = bytes ? rasterImageType(bytes) : null;
  return bytes && type ? `data:${type};base64,${toBase64(bytes)}` : null;
}

/**
 * The phone's Open VSX I/O over `platform`. Requests carry no cookies or credentials and go
 * straight to Open VSX, never through Noli Mesh; none is made until the user searches or installs.
 */
export function createOpenVsxIo(platform: OpenVsxPlatform): OpenVsxIo {
  return {
    host: {
      fetch: (url, { signal }) => openVsxFetch(platform, url, signal),
      sha256: (bytes) => platform.sha256(bytes),
      setTimeout: (run, ms) => platform.setTimeout(run, ms),
      clearTimeout: (handle) => platform.clearTimeout(handle),
    },
    icon: async (url, signal) => {
      const controller = new AbortController();
      const forward = () => controller.abort(signal.reason);
      if (signal.aborted) forward();
      else signal.addEventListener("abort", forward, { once: true });
      const timer = platform.setTimeout(() => controller.abort(), ICON_TIMEOUT_MS);
      try {
        return await loadIcon(platform, url, controller.signal);
      } catch {
        return null;
      } finally {
        platform.clearTimeout(timer);
        signal.removeEventListener("abort", forward);
        controller.abort();
      }
    },
  };
}
