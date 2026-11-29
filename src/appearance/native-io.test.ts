import { installTheme, searchThemes } from "@melonsmasher/noli-presentation/themes";

import { json, listingFor, sha256Hex, vsix } from "./__fixtures__/vsix";
import { MAX_ICON_BYTES, MAX_REDIRECTS, nativeOpenVsxIo } from "./native-io";
import { MAX_PACKAGE_BYTES, openVsxHost } from "./openvsx-host";

/**
 * The native adapter against a fake network that behaves like the platform
 * clients: `expo/fetch` follows redirects itself unless asked for
 * `redirect: "manual"` (OkHttp and URLSession do), and expo-file-system's
 * `downloadFileAsync` always follows them. Open VSX answers every file request
 * with a 302 to its content host, so the allowed hop is the real one.
 */

interface Page {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly chunks?: readonly Uint8Array[];
}
const API = "https://open-vsx.org/api";
/** Every search URL answers with this page. */
const SEARCH = `${API}/-/search?`;

// `mock` names: jest.mock factories may only reach these.
const mockWeb = new Map<string, Page>();
const mockRequested: string[] = [];
const mockDisk = new Map<string, Uint8Array[]>();
let mockPulled = 0;

const redirect = (location: string): Page => ({ status: 302, headers: { location } });
const page = (bytes: Uint8Array, type = "application/octet-stream"): Page => ({
  headers: { "content-type": type, "content-length": String(bytes.byteLength) },
  chunks: [bytes],
});

/** One request as the native client makes it: redirects followed unless manual. */
function mockFetch(
  url: string,
  init: { signal?: AbortSignal; redirect?: string } = {},
): Promise<Response> {
  mockRequested.push(url);
  init.signal?.throwIfAborted();
  const found = mockWeb.get(url.startsWith(SEARCH) ? SEARCH : url);
  if (!found) return Promise.reject(new TypeError("Network request failed"));
  const location = found.headers?.location;
  const status = found.status ?? 200;
  if (status >= 300 && status < 400 && location && init.redirect !== "manual") {
    return mockFetch(new URL(location, url).href, init);
  }
  const chunks = [...(found.chunks ?? [])];
  const body =
    chunks.length === 0
      ? null
      : new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              const chunk = chunks.shift();
              if (chunk) {
                mockPulled += 1;
                controller.enqueue(chunk);
              } else controller.close();
            },
          },
          { highWaterMark: 0 },
        );
  return Promise.resolve(
    new Response(body as unknown as BodyInit, { status, headers: found.headers ?? {} }),
  );
}

jest.mock("expo/fetch", () => ({
  fetch: (url: string, init: { signal?: AbortSignal; redirect?: string }) => mockFetch(url, init),
}));

jest.mock("expo-crypto", () => {
  const { webcrypto } = jest.requireActual<typeof import("node:crypto")>("node:crypto");
  return {
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    digest: (_algorithm: string, bytes: Uint8Array<ArrayBuffer>) =>
      webcrypto.subtle.digest("SHA-256", bytes),
    randomUUID: () => webcrypto.randomUUID(),
  };
});

jest.mock("expo-file-system", () => {
  const size = (path: string) =>
    (mockDisk.get(path) ?? []).reduce((sum, chunk) => sum + chunk.byteLength, 0);
  class File {
    readonly path: string;
    constructor(directory: string, name: string) {
      this.path = `${directory}/${name}`;
    }
    get exists() {
      return mockDisk.has(this.path);
    }
    get size() {
      return size(this.path);
    }
    create() {
      mockDisk.set(this.path, []);
    }
    open() {
      const path = this.path;
      return {
        writeBytes: async (bytes: Uint8Array) => void mockDisk.get(path)!.push(bytes.slice()),
        close: () => undefined,
      };
    }
    async bytes() {
      // A fresh ArrayBuffer, as expo-file-system returns (a Buffer may share a pool).
      return new Uint8Array(Buffer.concat(mockDisk.get(this.path) ?? []));
    }
    delete() {
      mockDisk.delete(this.path);
    }
    /** The native download: follows every redirect it is given. */
    static async downloadFileAsync(url: string, file: File) {
      const response = await mockFetch(url, { redirect: "follow" });
      if (!response.ok) throw new Error(`response has status ${response.status}`);
      mockDisk.set(file.path, [new Uint8Array(await response.arrayBuffer())]);
      return file;
    }
  }
  return { File, FileMode: { WriteOnly: "w" }, Paths: { cache: "cache", document: "document" } };
});

const CONTENT = "https://openvsx.eclipsecontent.org";
const EVIL = "https://evil.example";
const listing = listingFor("acme", "night");
const PATH = "acme/night/1.0.0/acme.night-1.0.0";

const offHost = () =>
  mockRequested.filter(
    (url) => !/^https:\/\/(open-vsx\.org|openvsx\.eclipsecontent\.org)\//.test(url),
  );
const cacheFiles = () => [...mockDisk.keys()].filter((path) => path.startsWith("cache/"));

async function serveNight() {
  const pkg = vsix({
    "package.json": json({
      publisher: "acme",
      name: "night",
      version: "1.0.0",
      license: "MIT",
      contributes: { themes: [{ label: "Night", uiTheme: "vs-dark", path: "./night.json" }] },
    }),
    "night.json": json({ colors: { "editor.background": "#101010" } }),
  });
  const sum = new TextEncoder().encode(`${await sha256Hex(pkg)}  acme.night-1.0.0.vsix`);
  // Open VSX's real shape: the API answers with a 302 to the content host.
  mockWeb.set(listing.vsix, redirect(`${CONTENT}/${PATH}.vsix`));
  mockWeb.set(listing.sha256, redirect(`${CONTENT}/${PATH}.sha256`));
  mockWeb.set(`${CONTENT}/${PATH}.vsix`, page(pkg));
  mockWeb.set(`${CONTENT}/${PATH}.sha256`, page(sum, "text/plain"));
}

const install = () => installTheme(openVsxHost(nativeOpenVsxIo, listing.vsix), listing);
const fetchVia = (url: string) =>
  nativeOpenVsxIo.fetch(url, { signal: new AbortController().signal });

beforeEach(() => {
  mockWeb.clear();
  mockDisk.clear();
  mockRequested.length = 0;
  mockPulled = 0;
});

describe("redirects through the native adapter", () => {
  it("installs across Open VSX's redirect to its content host (positive control)", async () => {
    await serveNight();
    const theme = await install();
    expect(theme.variants.map((v) => v.label)).toEqual(["Night"]);
    expect([...mockRequested].sort()).toEqual(
      [listing.sha256, `${CONTENT}/${PATH}.sha256`, listing.vsix, `${CONTENT}/${PATH}.vsix`].sort(),
    );
    expect(cacheFiles()).toEqual([]);
  });

  it("does not follow a search request redirected off Open VSX", async () => {
    mockWeb.set(SEARCH, redirect(`${EVIL}/search`));
    mockWeb.set(`${EVIL}/search`, page(json({ extensions: [] }), "application/json"));
    const search = searchThemes(openVsxHost(nativeOpenVsxIo), "night", "relevance");
    await expect(search).rejects.toThrow(/^Open VSX could not provide/);
    expect(mockRequested.length).toBe(1);
    expect(offHost()).toEqual([]);
  });

  it("does not follow a checksum redirected off Open VSX", async () => {
    await serveNight();
    mockWeb.set(listing.sha256, redirect(`${EVIL}/${PATH}.sha256`));
    mockWeb.set(`${EVIL}/${PATH}.sha256`, page(new TextEncoder().encode("0".repeat(64))));
    await expect(install()).rejects.toThrow(/^Open VSX could not provide/);
    expect(offHost()).toEqual([]);
  });

  it("does not follow a package download redirected off Open VSX", async () => {
    await serveNight();
    mockWeb.set(listing.vsix, redirect(`${EVIL}/${PATH}.vsix`));
    mockWeb.set(`${EVIL}/${PATH}.vsix`, page(new Uint8Array(64)));
    await expect(install()).rejects.toThrow(/^Open VSX could not provide/);
    expect(offHost()).toEqual([]);
    expect(cacheFiles()).toEqual([]);
  });

  it("does not follow a content-host hop that redirects off Open VSX again", async () => {
    await serveNight();
    mockWeb.set(`${CONTENT}/${PATH}.vsix`, redirect(`${EVIL}/${PATH}.vsix`));
    mockWeb.set(`${EVIL}/${PATH}.vsix`, page(new Uint8Array(64)));
    await expect(install()).rejects.toThrow(/^Open VSX could not provide/);
    expect(offHost()).toEqual([]);
  });

  it.each([
    ["http on the content host", `http://openvsx.eclipsecontent.org/${PATH}.json`],
    ["a lookalike host", `https://openvsx.eclipsecontent.org.evil.example/${PATH}.json`],
    ["credentials before another host", `https://open-vsx.org@evil.example/${PATH}.json`],
    ["another port", `https://openvsx.eclipsecontent.org:8443/${PATH}.json`],
    ["credentials on the content host", `https://user@openvsx.eclipsecontent.org/${PATH}.json`],
  ])("refuses a hop to %s", async (_why, target) => {
    mockWeb.set(`${API}/x.json`, redirect(target));
    mockWeb.set(new URL(target).href, page(json({}), "application/json"));
    const response = await fetchVia(`${API}/x.json`);
    expect(response.ok).toBe(false);
    expect(mockRequested).toEqual([`${API}/x.json`]);
  });

  it("resolves a relative Location against the hop that sent it", async () => {
    mockWeb.set(`${API}/a/x.json`, redirect("../b/x.json"));
    mockWeb.set(`${API}/b/x.json`, page(json({ ok: 1 }), "application/json"));
    const response = await fetchVia(`${API}/a/x.json`);
    expect(response.ok).toBe(true);
    expect(mockRequested).toEqual([`${API}/a/x.json`, `${API}/b/x.json`]);
  });

  it(`follows at most ${MAX_REDIRECTS} allowed hops`, async () => {
    for (let hop = 0; hop <= MAX_REDIRECTS + 1; hop += 1) {
      mockWeb.set(`${CONTENT}/${hop}`, redirect(`${CONTENT}/${hop + 1}`));
    }
    mockWeb.set(`${API}/start`, redirect(`${CONTENT}/0`));
    const response = await fetchVia(`${API}/start`);
    expect(response.ok).toBe(false);
    expect(mockRequested).toHaveLength(MAX_REDIRECTS + 1);
  });

  it("refuses to start anywhere but open-vsx.org", async () => {
    await expect(fetchVia(`${CONTENT}/${PATH}.vsix`)).rejects.toThrow(
      "Refused a request outside open-vsx.org.",
    );
    expect(mockRequested).toEqual([]);
  });
});

describe("the package download", () => {
  it("stops at a declared length over the cap without reading the body", async () => {
    await serveNight();
    const chunk = new Uint8Array(MiB);
    mockWeb.set(`${CONTENT}/${PATH}.vsix`, {
      headers: { "content-length": String(MAX_PACKAGE_BYTES + 1) },
      chunks: Array.from({ length: 21 }, () => chunk),
    });
    await expect(install()).rejects.toThrow("The theme package is too large.");
    expect(cacheFiles()).toEqual([]);
  });

  it("stops a stream with no length once it passes the cap", async () => {
    await serveNight();
    mockWeb.set(`${CONTENT}/${PATH}.vsix`, {
      chunks: Array.from({ length: 64 }, () => new Uint8Array(MiB)),
    });
    const progress: number[] = [];
    const file = nativeOpenVsxIo.cacheFile();
    const stop = new AbortController();
    const result = nativeOpenVsxIo.download(listing.vsix, file, {
      signal: stop.signal,
      onProgress: ({ bytesWritten }) => {
        progress.push(bytesWritten);
        if (bytesWritten > MAX_PACKAGE_BYTES) stop.abort(new Error("over"));
      },
    });
    await expect(result).rejects.toThrow("over");
    // Response's body may read one chunk ahead of the reader; the rest is never pulled.
    expect(mockPulled).toBeLessThanOrEqual(22);
    expect(progress.at(-1)).toBe(21 * MiB);
    expect(file.size).toBe(21 * MiB);
  });
});

describe("listing icons", () => {
  const ICON = `${API}/acme/night/1.0.0/file/icon.png`;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const load = () => nativeOpenVsxIo.icon(ICON, new AbortController().signal);

  it("loads an icon across the content-host redirect as a data URI", async () => {
    mockWeb.set(ICON, redirect(`${CONTENT}/acme/night/1.0.0/icon.png`));
    mockWeb.set(`${CONTENT}/acme/night/1.0.0/icon.png`, page(png, "image/png"));
    await expect(load()).resolves.toBe(
      `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
    );
  });

  it("does not follow an icon redirected off Open VSX", async () => {
    mockWeb.set(ICON, redirect(`${EVIL}/icon.png`));
    mockWeb.set(`${EVIL}/icon.png`, page(png, "image/png"));
    await expect(load()).resolves.toBeNull();
    expect(offHost()).toEqual([]);
  });

  it.each([
    ["HTML", "text/html"],
    ["SVG, which an Image cannot show", "image/svg+xml"],
  ])("drops an icon served as %s", async (_why, type) => {
    mockWeb.set(ICON, page(png, type));
    await expect(load()).resolves.toBeNull();
  });

  it(`drops an icon over ${MAX_ICON_BYTES / 1024} KiB by length or by stream; at the cap it loads`, async () => {
    mockWeb.set(ICON, page(new Uint8Array(MAX_ICON_BYTES + 1), "image/png"));
    await expect(load()).resolves.toBeNull();
    mockWeb.set(ICON, {
      headers: { "content-type": "image/png" },
      chunks: [new Uint8Array(MAX_ICON_BYTES), new Uint8Array(1)],
    });
    await expect(load()).resolves.toBeNull();
    mockWeb.set(ICON, page(new Uint8Array(MAX_ICON_BYTES), "image/png"));
    await expect(load()).resolves.toMatch(/^data:image\/png;base64,/);
  });
});

const MiB = 1024 * 1024;
