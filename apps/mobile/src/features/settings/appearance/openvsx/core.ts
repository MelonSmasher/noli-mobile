// Copied from the `themes` subpath of @melonsmasher/noli-presentation 0.1.0 (openvsx.js;
// PORT-PLAN.md §9.2), typed, with its errors as codes (errors.ts). Every host this file names is
// in the outbound gate's OPEN_VSX_HOSTS (scripts/check-outbound.ts).
import { unzipSync } from "fflate";

import { isOpenVsxError, OpenVsxError, type OpenVsxErrorCode } from "./errors";
import { appearanceOf, isRecord, parseJsonc, pickColors, type Appearance } from "./palette";

// Open VSX (the open VS Code extension registry) as a colour-theme source: search the Themes
// category, keep extensions whose manifest contributes colour themes under an open-source
// licence, then download the .vsix, verify its SHA-256 and read the theme files out of it.
// Network, timers and hashing come from the host, so tests run the same code.

const API = "https://open-vsx.org/api";
const JSON_TIMEOUT_MS = 10_000;
/** A whole package over a slow mobile link; the desktop allows the same. */
const PACKAGE_TIMEOUT_MS = 90_000;
export const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
export const MAX_JSON_BYTES = 512 * 1024;
const MAX_CHECKSUM_BYTES = 256;
/** One unpacked file, and every unpacked file together. */
const MAX_FILE_BYTES = 4 * MAX_JSON_BYTES;
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 4096;
export const MAX_THEMES = 40;
const MAX_INCLUDE_DEPTH = 8;
/** Asked of Open VSX; icon themes and closed licences are filtered out below. */
const SEARCH_SIZE = 16;
export const MAX_LISTINGS = 10;
/** Labels are kept as variant identities, so a runaway one is cut. */
const MAX_LABEL_LENGTH = 128;

export const OPEN_LICENSES: ReadonlySet<string> = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MPL-2.0",
  "Unlicense",
]);

export type ThemeSort = "relevance" | "downloadCount" | "rating" | "timestamp";

export interface ThemeListing {
  /** `namespace.name`, as Open VSX writes it. */
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly description: string;
  readonly version: string;
  readonly license: string;
  readonly downloads: number;
  readonly icon: string | null;
  readonly vsix: string;
  readonly sha256: string;
  /** Colour-theme labels from the manifest, so results can be told apart before install. */
  readonly variants: readonly string[];
}

export interface ThemeVariant {
  readonly label: string;
  readonly appearance: Appearance;
  /** The VS Code colours `pickColors` keeps, as the theme file writes them. */
  readonly colors: Readonly<Record<string, string>>;
}

export interface Theme {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly version: string;
  readonly license: string;
  readonly variants: readonly ThemeVariant[];
}

/** A streamed response body, as `ReadableStream<Uint8Array>` provides. */
export interface OpenVsxBody {
  getReader(): {
    read(): Promise<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>;
    cancel(reason?: unknown): Promise<void>;
    releaseLock(): void;
  };
}

/** The part of a fetch `Response` the client reads. */
export interface OpenVsxResponse {
  readonly ok: boolean;
  readonly headers: { get(name: string): string | null };
  readonly body: OpenVsxBody | null;
}

/** What the client needs from its host. Pass bound functions (wrap `fetch` and the timers). */
export interface OpenVsxHost {
  /** A GET with `fetch`'s contract: rejects on network failure and when `signal` aborts. */
  fetch(url: string, init: { signal: AbortSignal }): Promise<OpenVsxResponse>;
  sha256(bytes: Uint8Array): Promise<ArrayBuffer | Uint8Array>;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Package download progress; `total` is null without a usable Content-Length. */
export type InstallProgress = (received: number, total: number | null) => void;

type Fetched = "json" | "checksum" | "package";

const tooLarge = (what: Fetched): OpenVsxErrorCode =>
  what === "package" ? "package-too-large" : "response-too-large";

/** Only open-vsx.org may hand us file URLs. */
function trusted(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "open-vsx.org" &&
      url.port === "" &&
      url.username === "" &&
      url.password === ""
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

const PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function pathSegment(value: unknown): value is string {
  return typeof value === "string" && PATH_SEGMENT.test(value) && !value.includes("..");
}

function declaredLength(response: OpenVsxResponse): number | null {
  const header = response.headers.get("content-length");
  const length = header === null ? Number.NaN : Number(header);
  return Number.isSafeInteger(length) && length >= 0 ? length : null;
}

async function discard(body: OpenVsxBody | null) {
  try {
    await body?.getReader().cancel();
  } catch {
    // Already closed or failed; nothing left to release.
  }
}

async function readCapped(
  body: OpenVsxBody,
  limit: number,
  what: Fetched,
  declared: number | null,
  onProgress: InstallProgress | undefined,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    onProgress?.(0, declared);
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        throw new OpenVsxError({ code: tooLarge(what) });
      }
      chunks.push(next.value);
      onProgress?.(length, declared);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * GETs `url` with the request and the body read under one deadline and the caller's signal,
 * refusing a declared or streamed body over `limit`. Anything left unread is aborted.
 */
async function fetchCapped(
  host: OpenVsxHost,
  url: string,
  limit: number,
  what: Fetched,
  signal: AbortSignal | undefined,
  onProgress?: InstallProgress,
): Promise<Uint8Array> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = host.setTimeout(
    () => {
      timedOut = true;
      controller.abort(new OpenVsxError({ code: "timeout" }));
    },
    what === "package" ? PACKAGE_TIMEOUT_MS : JSON_TIMEOUT_MS,
  );
  const forward = () => controller.abort(signal?.reason);
  if (signal?.aborted) forward();
  else signal?.addEventListener("abort", forward, { once: true });
  // The caller's cancel stays theirs; the deadline is a timeout; anything else is the network.
  const settle = (cause: unknown): never => {
    if (signal?.aborted) throw signal.reason;
    if (timedOut) throw new OpenVsxError({ code: "timeout" });
    if (isOpenVsxError(cause)) throw cause;
    throw new OpenVsxError({ code: "unreachable", detail: String(cause) });
  };
  try {
    const response = await host.fetch(url, { signal: controller.signal }).catch(settle);
    if (!response.ok) {
      await discard(response.body);
      throw new OpenVsxError({ code: "unavailable" });
    }
    const declared = declaredLength(response);
    if (declared !== null && declared > limit) {
      await discard(response.body);
      throw new OpenVsxError({ code: tooLarge(what) });
    }
    if (response.body === null) throw new OpenVsxError({ code: "response-unreadable" });
    return await readCapped(response.body, limit, what, declared, onProgress).catch(settle);
  } finally {
    host.clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
    // Stops whatever is still downloading: a refused body, a failed read.
    controller.abort();
  }
}

async function fetchJson(host: OpenVsxHost, url: string, signal: AbortSignal | undefined) {
  const bytes = await fetchCapped(host, url, MAX_JSON_BYTES, "json", signal);
  const value = parseJsonc(new TextDecoder().decode(bytes));
  if (!value) throw new OpenVsxError({ code: "response-unreadable" });
  return value;
}

function contributions(manifest: Record<string, unknown>): Record<string, unknown>[] {
  const themes = isRecord(manifest.contributes) ? manifest.contributes.themes : null;
  return Array.isArray(themes) ? themes.filter(isRecord) : [];
}

function openLicense(value: unknown): string | null {
  return typeof value === "string" && OPEN_LICENSES.has(value.trim()) ? value.trim() : null;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? [...value.trim()].slice(0, max).join("") : "";
}

export async function searchThemes(
  host: OpenVsxHost,
  query: string,
  sort: ThemeSort,
  signal?: AbortSignal,
): Promise<ThemeListing[]> {
  const url = new URL(`${API}/-/search`);
  url.searchParams.set("query", query.trim().slice(0, 128));
  url.searchParams.set("category", "Themes");
  url.searchParams.set("sortBy", sort);
  url.searchParams.set("sortOrder", "desc");
  url.searchParams.set("size", String(SEARCH_SIZE));
  const result = await fetchJson(host, url.toString(), signal);
  const extensions = Array.isArray(result.extensions) ? result.extensions.filter(isRecord) : [];
  const listings = await Promise.allSettled(
    extensions.map(async (entry): Promise<ThemeListing | null> => {
      const files = isRecord(entry.files) ? entry.files : {};
      const { namespace, name, version } = entry;
      const vsix = trusted(files.download);
      const sha256 = trusted(files.sha256);
      if (!pathSegment(namespace) || !pathSegment(name) || !pathSegment(version)) return null;
      if (!vsix || !sha256) return null;
      const manifest = await fetchJson(
        host,
        `${API}/${namespace}/${name}/${version}/file/package.json`,
        signal,
      );
      const themes = contributions(manifest);
      const license = openLicense(manifest.license);
      if (!themes.length || !license) return null;
      return {
        id: `${namespace}.${name}`,
        name: text(entry.displayName, MAX_LABEL_LENGTH) || name,
        publisher: namespace,
        description: text(entry.description, 512),
        version,
        license,
        downloads:
          typeof entry.downloadCount === "number" && Number.isFinite(entry.downloadCount)
            ? Math.max(0, entry.downloadCount)
            : 0,
        icon: trusted(files.icon),
        vsix,
        sha256,
        variants: themes.flatMap((t) => (typeof t.label === "string" ? [t.label] : [])),
      };
    }),
  );
  signal?.throwIfAborted();
  if (extensions.length && listings.every((l) => l.status === "rejected")) {
    throw new OpenVsxError({ code: "details-unavailable" });
  }
  return listings
    .flatMap((l) => (l.status === "fulfilled" && l.value ? [l.value] : []))
    .slice(0, MAX_LISTINGS);
}

/** Resolves `./themes/x.json` against the file that names it, refusing to leave `extension/`. */
function packagePath(path: string, from = "extension/package.json"): string {
  if (path.length > 1024 || path.includes("\0") || /^[\\/]|^[a-z]:/i.test(path)) {
    throw new OpenVsxError({ code: "path-unsafe" });
  }
  const segments = from.split("/").slice(0, -1);
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length <= 1) throw new OpenVsxError({ code: "path-escapes" });
      segments.pop();
    } else segments.push(segment);
  }
  return segments.join("/");
}

/** Reads a theme file's colours, following VS Code's `include` chain. */
function themeColors(
  files: Readonly<Record<string, Uint8Array>>,
  path: string,
  depth = 0,
): Record<string, string> {
  if (depth > MAX_INCLUDE_DEPTH) throw new OpenVsxError({ code: "include-too-deep" });
  const bytes = files[path];
  if (!bytes) throw new OpenVsxError({ code: "theme-missing", detail: path });
  const theme = parseJsonc(new TextDecoder().decode(bytes));
  if (!theme) throw new OpenVsxError({ code: "theme-invalid", detail: path });
  const base =
    typeof theme.include === "string"
      ? themeColors(files, packagePath(theme.include, path), depth + 1)
      : {};
  return { ...base, ...pickColors(theme.colors) };
}

/** Builds variants from a manifest's contributions and the package's files. */
export function readVariants(
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, Uint8Array>>,
  fallbackName: string,
): ThemeVariant[] {
  const variants: ThemeVariant[] = [];
  const entries = contributions(manifest);
  if (entries.length > MAX_THEMES) throw new OpenVsxError({ code: "too-many-themes" });
  for (const contribution of entries) {
    if (typeof contribution.path !== "string") throw new OpenVsxError({ code: "theme-invalid" });
    const colors = themeColors(files, packagePath(contribution.path));
    if (!colors["editor.background"] && !colors["editorPane.background"]) {
      throw new OpenVsxError({ code: "no-background", detail: contribution.path });
    }
    const base = text(contribution.label, MAX_LABEL_LENGTH) || fallbackName;
    // Labels are persisted as variant identities: number repeats until each one is unique.
    let label = base;
    for (let copy = 2; variants.some((v) => v.label === label); copy += 1) {
      label = `${base} (${copy})`;
    }
    variants.push({ label, appearance: appearanceOf(colors, contribution.uiTheme), colors });
  }
  return variants;
}

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Unpacks only the manifest and JSON files: themes never need anything else. */
function unpack(bytes: Uint8Array): Record<string, Uint8Array> {
  let total = 0;
  let entries = 0;
  const declared = new Map<string, number>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        entries += 1;
        if (entries > MAX_ARCHIVE_ENTRIES) {
          throw new OpenVsxError({ code: "archive-unreadable", detail: "too many entries" });
        }
        if (file.name !== "extension/package.json" && !/^extension\/.+\.jsonc?$/i.test(file.name)) {
          return false;
        }
        // fflate copies a stored entry by its compressed size and inflates the others into the
        // declared size: both count against the caps, and a stored entry's must agree.
        const largest = Math.max(file.size, file.originalSize);
        total += largest;
        if (
          (file.compression === 0 && file.size !== file.originalSize) ||
          largest > MAX_FILE_BYTES ||
          total > MAX_UNPACKED_BYTES
        ) {
          throw new OpenVsxError({
            code: "archive-unreadable",
            detail: "inconsistent or too large",
          });
        }
        declared.set(file.name, file.originalSize);
        return true;
      },
    });
  } catch (cause) {
    if (isOpenVsxError(cause)) throw cause;
    throw new OpenVsxError({ code: "archive-unreadable", detail: String(cause) });
  }
  for (const [name, data] of Object.entries(files)) {
    if (data.byteLength !== declared.get(name)) {
      throw new OpenVsxError({ code: "archive-unreadable", detail: `${name}: size mismatch` });
    }
  }
  return files;
}

export async function installTheme(
  host: OpenVsxHost,
  listing: ThemeListing,
  options: { readonly signal?: AbortSignal; readonly onProgress?: InstallProgress } = {},
): Promise<Theme> {
  const { signal, onProgress } = options;
  // Either request failing stops the other, so no download runs on behind a failure.
  const both = new AbortController();
  const stop = () => both.abort(signal?.reason);
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  let bytes: Uint8Array;
  let checksum: Uint8Array;
  try {
    [bytes, checksum] = await Promise.all([
      fetchCapped(host, listing.vsix, MAX_PACKAGE_BYTES, "package", both.signal, onProgress),
      fetchCapped(host, listing.sha256, MAX_CHECKSUM_BYTES, "checksum", both.signal),
    ]);
  } catch (cause) {
    both.abort(cause);
    throw cause;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  signal?.throwIfAborted();
  const expected = new TextDecoder().decode(checksum).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const actual = hex(await host.sha256(bytes));
  if (!/^[\da-f]{64}$/.test(expected) || actual !== expected) {
    throw new OpenVsxError({ code: "checksum-mismatch" });
  }
  const files = unpack(bytes);
  const packaged = files["extension/package.json"];
  if (!packaged) throw new OpenVsxError({ code: "manifest-missing" });
  const manifest = parseJsonc(new TextDecoder().decode(packaged));
  if (!manifest) throw new OpenVsxError({ code: "manifest-missing", detail: "invalid" });
  if (
    `${String(manifest.publisher)}.${String(manifest.name)}`.toLowerCase() !==
      listing.id.toLowerCase() ||
    manifest.version !== listing.version
  ) {
    throw new OpenVsxError({ code: "manifest-mismatch" });
  }
  const license = openLicense(manifest.license);
  if (!license) throw new OpenVsxError({ code: "license-unsupported" });
  const variants = readVariants(manifest, files, listing.name);
  if (!variants.length) throw new OpenVsxError({ code: "no-themes" });
  return {
    id: listing.id,
    name: listing.name,
    publisher: listing.publisher,
    version: listing.version,
    license,
    variants,
  };
}
