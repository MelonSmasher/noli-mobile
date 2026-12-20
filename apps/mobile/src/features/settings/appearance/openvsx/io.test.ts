import { strToU8 } from "fflate";
import { describe, expect, it, vi } from "vite-plus/test";

import { installTheme, MAX_PACKAGE_BYTES, searchThemes } from "./core";
import { createOpenVsxIo, MAX_ICON_BYTES, MAX_REDIRECTS, openVsxFetch } from "./io";
import {
  API,
  CONTENT,
  fakeNetwork,
  json,
  listingFor,
  redirect,
  served,
  sha256Hex,
  vsix,
  type Served,
} from "./vsix.test-support";

/**
 * The phone's I/O against a network that answers as Open VSX does: every file request on the API
 * host is a 302 to the content host, so that hop is the real one. Nothing else may be asked.
 */

const MiB = 1024 * 1024;
const EVIL = "https://evil.example";
const listing = listingFor("acme", "night");
const PATH = "acme/night/1.0.0/acme.night-1.0.0";

function web(pages: Record<string, Served>) {
  const network = fakeNetwork((url) => pages[url.startsWith(`${API}/-/search?`) ? "search" : url]);
  const offHost = () =>
    network.requested.filter(
      (url) => !/^https:\/\/(open-vsx\.org|openvsx\.eclipsecontent\.org)\//.test(url),
    );
  return { network, io: createOpenVsxIo(network.platform), offHost };
}

async function nightPages(): Promise<Record<string, Served>> {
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
  const sum = strToU8(`${await sha256Hex(pkg)}  acme.night-1.0.0.vsix`);
  return {
    [listing.vsix]: redirect(`${CONTENT}/${PATH}.vsix`),
    [listing.sha256]: redirect(`${CONTENT}/${PATH}.sha256`),
    [`${CONTENT}/${PATH}.vsix`]: served(pkg),
    [`${CONTENT}/${PATH}.sha256`]: served(sum),
  };
}

const signal = () => new AbortController().signal;

describe("redirects", () => {
  it("installs across Open VSX's redirect to its content host", async () => {
    const { network, io } = web(await nightPages());
    const theme = await installTheme(io.host, listing);
    expect(theme.variants.map((v) => v.label)).toEqual(["Night"]);
    expect([...network.requested].sort()).toEqual(
      [listing.sha256, `${CONTENT}/${PATH}.sha256`, listing.vsix, `${CONTENT}/${PATH}.vsix`].sort(),
    );
  });

  it("refuses an answer a native client fetched off Open VSX by following a redirect itself", async () => {
    const { network } = web(await nightPages());
    const followed = {
      ...network.platform,
      // The client answers a request with a 200 it fetched from elsewhere.
      fetch: async (url: string, init: Parameters<typeof network.platform.fetch>[1]) => {
        const { headers, body } = await network.platform.fetch(url, init);
        return {
          ok: true,
          status: 200,
          headers,
          body,
          url: `${EVIL}/package.vsix`,
          redirected: true,
        };
      },
    };
    await expect(installTheme(createOpenVsxIo(followed).host, listing)).rejects.toMatchObject({
      code: "destination",
      detail: `${EVIL}/package.vsix`,
    });
  });

  it.each([
    ["an answer from another host, not marked redirected", `${EVIL}/package.vsix`, false],
    ["an answer marked redirected, from the host it asked", undefined, true],
  ] as const)("refuses %s", async (_case, answeredUrl, redirected) => {
    const { network } = web(await nightPages());
    const client = {
      ...network.platform,
      fetch: async (url: string, init: Parameters<typeof network.platform.fetch>[1]) => {
        const { headers, body } = await network.platform.fetch(url, init);
        return { ok: true, status: 200, headers, body, url: answeredUrl ?? url, redirected };
      },
    };
    await expect(installTheme(createOpenVsxIo(client).host, listing)).rejects.toMatchObject({
      code: "destination",
    });
  });

  it("follows Open VSX's redirect when the client marks the unfollowed 302 redirected (Android)", async () => {
    const { network } = web(await nightPages());
    const android = {
      ...network.platform,
      fetch: async (url: string, init: Parameters<typeof network.platform.fetch>[1]) => {
        const response = await network.platform.fetch(url, init);
        const { ok, status, headers, body } = response;
        return { ok, status, headers, body, url, redirected: status >= 300 && status <= 399 };
      },
    };
    const theme = await installTheme(createOpenVsxIo(android).host, listing);
    expect(theme.variants.map((v) => v.label)).toEqual(["Night"]);
  });

  it("does not follow a search request redirected off Open VSX", async () => {
    const { network, io, offHost } = web({
      search: redirect(`${EVIL}/search`),
      [`${EVIL}/search`]: served(json({ extensions: [] })),
    });
    await expect(searchThemes(io.host, "night", "relevance")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(network.requested).toHaveLength(1);
    expect(offHost()).toEqual([]);
  });

  it("does not follow a checksum redirected off Open VSX", async () => {
    const pages = await nightPages();
    const { io, offHost } = web({
      ...pages,
      [listing.sha256]: redirect(`${EVIL}/${PATH}.sha256`),
      [`${EVIL}/${PATH}.sha256`]: served(strToU8("0".repeat(64))),
    });
    await expect(installTheme(io.host, listing)).rejects.toMatchObject({ code: "unavailable" });
    expect(offHost()).toEqual([]);
  });

  it("does not follow a package download redirected off Open VSX", async () => {
    const pages = await nightPages();
    const { io, offHost } = web({
      ...pages,
      [listing.vsix]: redirect(`${EVIL}/${PATH}.vsix`),
      [`${EVIL}/${PATH}.vsix`]: served(new Uint8Array(64)),
    });
    await expect(installTheme(io.host, listing)).rejects.toMatchObject({ code: "unavailable" });
    expect(offHost()).toEqual([]);
  });

  it("does not follow a content-host hop that redirects off Open VSX again", async () => {
    const pages = await nightPages();
    const { io, offHost } = web({
      ...pages,
      [`${CONTENT}/${PATH}.vsix`]: redirect(`${EVIL}/${PATH}.vsix`),
      [`${EVIL}/${PATH}.vsix`]: served(new Uint8Array(64)),
    });
    await expect(installTheme(io.host, listing)).rejects.toMatchObject({ code: "unavailable" });
    expect(offHost()).toEqual([]);
  });

  it.each([
    ["http on the content host", `http://openvsx.eclipsecontent.org/${PATH}.json`],
    ["a lookalike host", `https://openvsx.eclipsecontent.org.evil.example/${PATH}.json`],
    ["credentials before another host", `https://open-vsx.org@evil.example/${PATH}.json`],
    ["another port", `https://openvsx.eclipsecontent.org:8443/${PATH}.json`],
    ["credentials on the content host", `https://user@openvsx.eclipsecontent.org/${PATH}.json`],
  ])("refuses a hop to %s", async (_why, target) => {
    const { network } = web({
      [`${API}/x.json`]: redirect(target),
      [new URL(target).href]: served(json({})),
    });
    const response = await openVsxFetch(network.platform, `${API}/x.json`, signal());
    expect(response.ok).toBe(false);
    expect(network.requested).toEqual([`${API}/x.json`]);
  });

  it("resolves a relative Location against the hop that sent it", async () => {
    const { network } = web({
      [`${API}/a/x.json`]: redirect("../b/x.json"),
      [`${API}/b/x.json`]: served(json({ ok: 1 })),
    });
    const response = await openVsxFetch(network.platform, `${API}/a/x.json`, signal());
    expect(response.ok).toBe(true);
    expect(network.requested).toEqual([`${API}/a/x.json`, `${API}/b/x.json`]);
  });

  it(`follows at most ${MAX_REDIRECTS} allowed hops`, async () => {
    const pages: Record<string, Served> = { [`${API}/start`]: redirect(`${CONTENT}/0`) };
    for (let hop = 0; hop <= MAX_REDIRECTS + 1; hop += 1) {
      pages[`${CONTENT}/${hop}`] = redirect(`${CONTENT}/${hop + 1}`);
    }
    const { network } = web(pages);
    const response = await openVsxFetch(network.platform, `${API}/start`, signal());
    expect(response.ok).toBe(false);
    expect(network.requested).toHaveLength(MAX_REDIRECTS + 1);
  });

  it("refuses to start anywhere but open-vsx.org", async () => {
    const { network } = web({});
    for (const url of [`${CONTENT}/${PATH}.vsix`, "http://open-vsx.org/api/x", `${EVIL}/x`]) {
      await expect(openVsxFetch(network.platform, url, signal())).rejects.toMatchObject({
        code: "destination",
      });
    }
    expect(network.requested).toEqual([]);
  });
});

describe("the package download", () => {
  it("stops at a declared length over the cap on the content host without reading it", async () => {
    const pages = await nightPages();
    const { network, io } = web({
      ...pages,
      [`${CONTENT}/${PATH}.vsix`]: {
        chunks: Array.from({ length: 21 }, () => new Uint8Array(MiB)),
        length: MAX_PACKAGE_BYTES + 1,
      },
    });
    await expect(installTheme(io.host, listing)).rejects.toMatchObject({
      code: "package-too-large",
    });
    // The checksum's one chunk, and at most one the stream read ahead.
    expect(network.pulled).toBeLessThanOrEqual(2);
  });

  it("stops a stream with no length once it passes the cap", async () => {
    const pages = await nightPages();
    const { network, io } = web({
      ...pages,
      [`${CONTENT}/${PATH}.vsix`]: {
        chunks: Array.from({ length: 64 }, () => new Uint8Array(MiB)),
      },
    });
    await expect(installTheme(io.host, listing)).rejects.toMatchObject({
      code: "package-too-large",
    });
    expect(network.pulled).toBeLessThanOrEqual(23);
  });
});

describe("listing icons", () => {
  const ICON = `${API}/acme/night/1.0.0/file/icon.png`;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const pngOf = (size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set(png.subarray(0, 8));
    return bytes;
  };
  const load = (pages: Record<string, Served>) => web(pages).io.icon(ICON, signal());

  it("loads an icon across the content-host redirect as a data URI", async () => {
    await expect(
      load({
        [ICON]: redirect(`${CONTENT}/acme/night/1.0.0/icon.png`),
        [`${CONTENT}/acme/night/1.0.0/icon.png`]: served(png, undefined, {
          "content-type": "application/octet-stream",
        }),
      }),
    ).resolves.toBe(`data:image/png;base64,${btoa(String.fromCharCode(...png))}`);
  });

  it("does not follow an icon redirected off Open VSX", async () => {
    const { io, offHost } = web({
      [ICON]: redirect(`${EVIL}/icon.png`),
      [`${EVIL}/icon.png`]: served(png),
    });
    await expect(io.icon(ICON, signal())).resolves.toBeNull();
    expect(offHost()).toEqual([]);
  });

  it.each([
    ["HTML", strToU8("<html><script>alert(1)</script></html>")],
    ["SVG, which could run script", strToU8('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["empty", new Uint8Array(0)],
  ])("drops an icon whose bytes are %s", async (_why, bytes) => {
    await expect(
      load({ [ICON]: served(bytes, undefined, { "content-type": "image/png" }) }),
    ).resolves.toBeNull();
  });

  it("drops an icon on an HTTP error or a network failure", async () => {
    await expect(load({ [ICON]: { status: 404, chunks: [png] } })).resolves.toBeNull();
    await expect(load({})).resolves.toBeNull();
  });

  it(`drops an icon over ${MAX_ICON_BYTES / 1024} KiB by length or by stream; at the cap it loads`, async () => {
    await expect(load({ [ICON]: served(pngOf(MAX_ICON_BYTES + 1)) })).resolves.toBeNull();
    await expect(
      load({ [ICON]: { chunks: [pngOf(MAX_ICON_BYTES), new Uint8Array(1)] } }),
    ).resolves.toBeNull();
    await expect(load({ [ICON]: served(pngOf(MAX_ICON_BYTES)) })).resolves.toMatch(
      /^data:image\/png;base64,/,
    );
  });

  it("gives up on an icon that has not arrived in 10 seconds", async () => {
    vi.useFakeTimers();
    try {
      const { network } = web({});
      const stalled = {
        ...network.platform,
        fetch: (_url: string, init: Parameters<typeof network.platform.fetch>[1]) =>
          new Promise<never>((_, reject) => {
            init.signal.addEventListener("abort", () => reject(init.signal.reason));
          }),
      };
      const pending = createOpenVsxIo(stalled).icon(ICON, signal());
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
