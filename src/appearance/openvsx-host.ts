import type {
  OpenVsxBody,
  OpenVsxHost,
  OpenVsxResponse,
} from "@melonsmasher/noli-presentation/themes";

/**
 * The Open VSX core's package cap (openvsx.ts `MAX_VSIX_BYTES`). The download
 * stops once it is passed, so the core never unzips more.
 */
export const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;

/** The core's words for an oversize package, so every oversize path reads the same. */
const PACKAGE_TOO_LARGE = "The theme package is too large.";

/** Package download progress; `totalBytes` is -1 without a Content-Length. */
export interface DownloadProgress {
  readonly bytesWritten: number;
  readonly totalBytes: number;
}

/** A file in the app's cache directory. */
export interface CacheFile {
  readonly exists: boolean;
  readonly size: number;
  bytes(): Promise<Uint8Array>;
  delete(): void;
}

/** What the mobile adapter needs from the platform; tests inject their own. */
export interface OpenVsxIo<F extends CacheFile = CacheFile> {
  /**
   * Streaming fetch (`expo/fetch`), for the JSON and checksum requests. A
   * redirect off Open VSX's hosts is not followed: its 3xx comes back, not ok.
   */
  fetch(url: string, init: { signal: AbortSignal }): Promise<OpenVsxResponse>;
  /** A new, not yet created file in the cache directory. */
  cacheFile(): F;
  /**
   * Downloads `url` into `file` in the cache directory. Resolves `ok: false`
   * for an HTTP error status or an unfollowed redirect; rejects on network
   * failure and when `signal` aborts.
   */
  download(
    url: string,
    file: F,
    options: { signal: AbortSignal; onProgress: (progress: DownloadProgress) => void },
  ): Promise<{ ok: boolean }>;
  sha256(bytes: Uint8Array): Promise<ArrayBuffer | Uint8Array>;
  /**
   * A listing icon as a URI an Image can show without its own request, or
   * null when it is unavailable, too large or not an image.
   */
  icon(url: string, signal: AbortSignal): Promise<string | null>;
}

const NO_HEADERS = { get: () => null };

/** A body whose first read fails: the download was stopped past the cap. */
function failingBody(message: string): OpenVsxBody {
  return {
    getReader: () => ({
      read: () => Promise.reject(new Error(message)),
      cancel: () => Promise.resolve(),
      releaseLock: () => undefined,
    }),
  };
}

/**
 * Fetches a package into the cache directory, stopping once the declared or
 * written size passes MAX_PACKAGE_BYTES, and reads it into memory only when it
 * is within the cap. The cache file is deleted on every path before this
 * returns.
 */
async function downloadPackage<F extends CacheFile>(
  io: OpenVsxIo<F>,
  url: string,
  signal: AbortSignal,
): Promise<OpenVsxResponse> {
  const file = io.cacheFile();
  const stop = new AbortController();
  const forward = () => stop.abort(signal.reason);
  if (signal.aborted) forward();
  else signal.addEventListener("abort", forward, { once: true });
  let declared: number | null = null;
  let overflow = false;
  try {
    let ok = true;
    try {
      ({ ok } = await io.download(url, file, {
        signal: stop.signal,
        onProgress: ({ bytesWritten, totalBytes }) => {
          if (totalBytes >= 0) declared = totalBytes;
          if (!overflow && (totalBytes > MAX_PACKAGE_BYTES || bytesWritten > MAX_PACKAGE_BYTES)) {
            overflow = true;
            stop.abort(new Error(PACKAGE_TOO_LARGE));
          }
        },
      }));
    } catch (cause) {
      // Our own stop is the size cap, reported below; anything else is the core's to word.
      if (!overflow || signal.aborted) throw cause;
    }
    if (!ok)
      return {
        ok: false,
        headers: NO_HEADERS,
        body: null,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    // Progress is the I/O's report, not the file: a finished download is measured too.
    if (!overflow && file.exists && file.size > MAX_PACKAGE_BYTES) overflow = true;
    const length = declared === null ? null : String(declared);
    const headers = {
      get: (name: string) => (name.toLowerCase() === "content-length" ? length : null),
    };
    if (overflow) {
      // A declared length over the cap fails the core's header check before the
      // body is read; otherwise the body fails as an over-long stream does.
      return {
        ok: true,
        headers,
        body: failingBody(PACKAGE_TOO_LARGE),
        arrayBuffer: () => Promise.reject(new Error(PACKAGE_TOO_LARGE)),
      };
    }
    const bytes = await file.bytes();
    // No stream: the core size-checks the bytes once read, after the header check.
    return { ok: true, headers, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer };
  } finally {
    signal.removeEventListener("abort", forward);
    try {
      if (file.exists) file.delete();
    } catch (cause) {
      console.warn("Could not delete a theme download from the cache.", cause);
    }
  }
}

/**
 * The Open VSX core's host on React Native. JSON and checksum requests use the
 * streaming fetch, so the core counts their bytes as they arrive. The package
 * named by `packageUrl` (an install's `listing.vsix`) is downloaded to the
 * cache directory instead.
 */
export function openVsxHost<F extends CacheFile>(
  io: OpenVsxIo<F>,
  packageUrl?: string,
): OpenVsxHost {
  return {
    fetch: (url, init) =>
      url === packageUrl ? downloadPackage(io, url, init.signal) : io.fetch(url, init),
    sha256: (bytes) => io.sha256(bytes),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as number),
  };
}
