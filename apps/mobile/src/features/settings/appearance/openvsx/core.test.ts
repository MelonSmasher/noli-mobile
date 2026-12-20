import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vite-plus/test";

import { installTheme, MAX_PACKAGE_BYTES, searchThemes, type ThemeListing } from "./core";
import { createOpenVsxIo } from "./io";
import {
  API,
  fakeNetwork,
  json,
  listingFor,
  packageRoute,
  served,
  vsix,
  type Served,
} from "./vsix.test-support";

/**
 * The Open VSX guards as the phone runs them: the core through the phone's I/O over an injected
 * network. Each refusal has a positive control next to it, so a guard that refused everything
 * would fail.
 */

const MiB = 1024 * 1024;
const listing = listingFor("acme", "night");
const NIGHT = { "editor.background": "#101010", "editor.foreground": "#e0e0e0" };

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    publisher: "acme",
    name: "night",
    version: "1.0.0",
    license: "MIT",
    contributes: { themes: [{ label: "Night", uiTheme: "vs-dark", path: "./themes/night.json" }] },
    ...overrides,
  };
}

const nightPackage = (overrides: Record<string, unknown> = {}, colors: object = NIGHT) =>
  vsix({ "package.json": json(manifest(overrides)), "themes/night.json": json({ colors }) });

async function install(pkg: Served, checksum?: string, target: ThemeListing = listing) {
  const network = fakeNetwork(await packageRoute(target, pkg, checksum));
  const progress: Array<readonly [number, number | null]> = [];
  const result = installTheme(createOpenVsxIo(network.platform).host, target, {
    onProgress: (received, total) => progress.push([received, total]),
  });
  return { network, result, progress };
}

describe("installing", () => {
  it("installs a valid package, kept in memory, and reports its progress", async () => {
    const pkg = nightPackage();
    const { result, progress } = await install(served(pkg));
    await expect(result).resolves.toEqual({
      id: "acme.night",
      name: "night",
      publisher: "acme",
      version: "1.0.0",
      license: "MIT",
      variants: [{ label: "Night", appearance: "dark", colors: NIGHT }],
    });
    expect(progress).toEqual([
      [0, pkg.byteLength],
      [pkg.byteLength, pkg.byteLength],
    ]);
  });

  it("rejects a package whose bytes do not match the published SHA-256", async () => {
    const { result } = await install(
      served(nightPackage()),
      `${"0".repeat(64)}  acme.night-1.0.0.vsix`,
    );
    await expect(result).rejects.toMatchObject({ code: "checksum-mismatch" });
  });

  it("rejects a malformed checksum", async () => {
    const short = await install(served(nightPackage()), "abc123");
    await expect(short.result).rejects.toMatchObject({ code: "checksum-mismatch" });
    const notHex = await install(served(nightPackage()), `${"z".repeat(64)}\n`);
    await expect(notHex.result).rejects.toMatchObject({ code: "checksum-mismatch" });
  });

  it("refuses an oversize package by its declared length without reading it", async () => {
    const chunk = new Uint8Array(MiB);
    const pkg: Served = { chunks: Array.from({ length: 25 }, () => chunk), length: 25 * MiB };
    const { network, result } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toMatchObject({ code: "package-too-large" });
    expect(network.pulled).toBeLessThanOrEqual(1);
  });

  it("refuses an oversize package by its streamed size when no length is declared", async () => {
    const chunk = new Uint8Array(MiB);
    const pkg: Served = { chunks: Array.from({ length: 64 }, () => chunk) };
    const { network, result, progress } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toMatchObject({ code: "package-too-large" });
    // Stopped just past 20 MiB, not after all 64 (plus the checksum's one chunk).
    expect(progress.at(-1)).toEqual([20 * MiB, null]);
    expect(network.pulled).toBeLessThanOrEqual(23);
  });

  it("refuses a package that understates its length", async () => {
    const chunk = new Uint8Array(MiB);
    const pkg: Served = { chunks: Array.from({ length: 22 }, () => chunk), length: 1000 };
    const { result, progress } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toMatchObject({ code: "package-too-large" });
    expect(progress.at(-1)?.[0]).toBe(MAX_PACKAGE_BYTES);
  });

  it("lets a package of exactly 20 MiB through to the integrity check", async () => {
    const pkg: Served = { chunks: [new Uint8Array(MAX_PACKAGE_BYTES)], length: MAX_PACKAGE_BYTES };
    const { result } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toMatchObject({ code: "checksum-mismatch" });
  });

  it("reports an HTTP error from the package download", async () => {
    const { result } = await install({ status: 404, chunks: [] }, "0".repeat(64));
    await expect(result).rejects.toMatchObject({ code: "unavailable" });
  });

  it("reports a network failure as unreachable", async () => {
    const network = fakeNetwork(() => undefined);
    await expect(
      installTheme(createOpenVsxIo(network.platform).host, listing),
    ).rejects.toMatchObject({ code: "unreachable" });
  });

  it("rejects with the caller's reason when the caller cancels", async () => {
    const network = fakeNetwork(
      await packageRoute(listing, { chunks: [new Uint8Array(10), new Uint8Array(10)] }),
    );
    const controller = new AbortController();
    const reason = new Error("closed");
    const pending = installTheme(createOpenVsxIo(network.platform).host, listing, {
      signal: controller.signal,
    });
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  it("times out a package that stops arriving after 90 seconds", async () => {
    vi.useFakeTimers();
    try {
      const network = fakeNetwork((url) =>
        url === listing.sha256 ? served(strToU8("0".repeat(64))) : undefined,
      );
      const stalled = {
        ...network.platform,
        fetch: (url: string, init: Parameters<typeof network.platform.fetch>[1]) =>
          url === listing.vsix
            ? new Promise<never>((_, reject) => {
                init.signal.addEventListener("abort", () => reject(init.signal.reason));
              })
            : network.platform.fetch(url, init),
      };
      const pending = installTheme(createOpenVsxIo(stalled).host, listing);
      const settled = expect(pending).rejects.toMatchObject({ code: "timeout" });
      await vi.advanceTimersByTimeAsync(89_999);
      await vi.advanceTimersByTimeAsync(1);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an oversize checksum file (256 B cap)", async () => {
    const pkg = nightPackage();
    const network = fakeNetwork((url) =>
      url === listing.vsix
        ? served(pkg)
        : url === listing.sha256
          ? served(new Uint8Array(257))
          : undefined,
    );
    await expect(
      installTheme(createOpenVsxIo(network.platform).host, listing),
    ).rejects.toMatchObject({ code: "response-too-large" });
  });

  it("refuses a file over 2 MiB inside the package", async () => {
    const big = vsix({
      "package.json": json(manifest()),
      "themes/night.json": json({ colors: NIGHT }),
      "themes/huge.json": new Uint8Array(2 * MiB + 1).fill(0x20),
    });
    await expect((await install(served(big))).result).rejects.toMatchObject({
      code: "archive-unreadable",
    });
    const atLimit = vsix({
      "package.json": json(manifest()),
      "themes/night.json": json({ colors: NIGHT }),
      "themes/huge.json": new Uint8Array(2 * MiB).fill(0x20),
    });
    await expect((await install(served(atLimit))).result).resolves.toMatchObject({
      id: "acme.night",
    });
  });

  it("refuses packages whose JSON files total more than 64 MiB", async () => {
    // Real 2 MiB entries (zeros deflate to a few KiB each): the filter sums them before inflating.
    const padded = (pads: number) => {
      const entries: Record<string, Uint8Array> = {
        "extension/package.json": json(manifest()),
        "extension/themes/night.json": json({ colors: NIGHT }),
      };
      const pad = new Uint8Array(2 * MiB);
      for (let i = 0; i < pads; i++) entries[`extension/themes/pad${i}.json`] = pad;
      return zipSync(entries).slice();
    };
    // 31 × 2 MiB plus the theme stays under 64 MiB; 32 × 2 MiB plus the theme does not.
    await expect((await install(served(padded(31)))).result).resolves.toMatchObject({
      id: "acme.night",
    });
    await expect((await install(served(padded(32)))).result).rejects.toMatchObject({
      code: "archive-unreadable",
    });
  });

  it("follows include chains up to 8 deep and refuses 9", async () => {
    const chain = (depth: number) => {
      const files: Record<string, Uint8Array> = { "package.json": json(manifest()) };
      for (let i = 0; i < depth; i++)
        files[`themes/${i ? `inc${i}` : "night"}.json`] = json({ include: `./inc${i + 1}.json` });
      files[`themes/inc${depth}.json`] = json({ colors: NIGHT });
      return vsix(files);
    };
    await expect((await install(served(chain(8)))).result).resolves.toMatchObject({
      variants: [{ colors: NIGHT }],
    });
    await expect((await install(served(chain(9)))).result).rejects.toMatchObject({
      code: "include-too-deep",
    });
  });

  it("reads JSON with comments and trailing commas, keeping only the colours it uses", async () => {
    const pkg = vsix({
      "package.json": json(manifest()),
      "themes/night.json": strToU8(
        '// Night\n{ "colors": { "editor.background": "#101010", /* x */ "editor.lineHighlightBackground": "#202020", "focusBorder": "red", }, }',
      ),
    });
    await expect((await install(served(pkg))).result).resolves.toMatchObject({
      variants: [{ colors: { "editor.background": "#101010" } }],
    });
  });

  it.each([
    ["a ../ escape", "../../outside.json", "path-escapes"],
    ["an absolute path", "/etc/theme.json", "path-unsafe"],
    ["a drive path", "C:\\themes\\night.json", "path-unsafe"],
    ["a NUL byte", "./themes/night.json\0.png", "path-unsafe"],
    ["an over-long path", `./${"a/".repeat(512)}night.json`, "path-unsafe"],
  ])("refuses %s in a theme path", async (_name, path, code) => {
    const pkg = vsix({
      "package.json": json(manifest({ contributes: { themes: [{ label: "Night", path }] } })),
      "themes/night.json": json({ colors: NIGHT }),
    });
    await expect((await install(served(pkg))).result).rejects.toMatchObject({ code });
  });

  it("refuses a package licence outside the allowlist even with a valid checksum", async () => {
    await expect(
      (await install(served(nightPackage({ license: "GPL-3.0" })))).result,
    ).rejects.toMatchObject({ code: "license-unsupported" });
  });

  it.each([
    ["publisher", { publisher: "mallory" }],
    ["name", { name: "day" }],
    ["version", { version: "1.0.1" }],
  ])("refuses a manifest whose %s does not match the listing", async (_field, overrides) => {
    await expect((await install(served(nightPackage(overrides)))).result).rejects.toMatchObject({
      code: "manifest-mismatch",
    });
  });

  it("refuses a package without a manifest", async () => {
    const pkg = vsix({ "themes/night.json": json({ colors: NIGHT }) });
    await expect((await install(served(pkg))).result).rejects.toMatchObject({
      code: "manifest-missing",
    });
  });

  it("accepts 40 theme contributions and refuses 41", async () => {
    const many = (count: number) =>
      vsix({
        "package.json": json(
          manifest({
            contributes: {
              themes: Array.from({ length: count }, (_, i) => ({
                label: `Night ${i}`,
                path: "./themes/night.json",
              })),
            },
          }),
        ),
        "themes/night.json": json({ colors: NIGHT }),
      });
    const forty = await (await install(served(many(40)))).result;
    expect(forty.variants).toHaveLength(40);
    await expect((await install(served(many(41)))).result).rejects.toMatchObject({
      code: "too-many-themes",
    });
  });

  it("keeps repeated labels apart and judges an undeclared appearance by the canvas", async () => {
    const pkg = vsix({
      "package.json": json(
        manifest({
          contributes: {
            themes: [
              { label: "Acme", path: "./themes/night.json" },
              { label: "Acme", path: "./themes/day.json" },
              { label: "Acme", path: "./themes/day.json" },
            ],
          },
        }),
      ),
      "themes/night.json": json({ colors: NIGHT }),
      "themes/day.json": json({ colors: { "editor.background": "#fafafa" } }),
    });
    const theme = await (await install(served(pkg))).result;
    expect(theme.variants.map((v) => [v.label, v.appearance])).toEqual([
      ["Acme", "dark"],
      ["Acme (2)", "light"],
      ["Acme (3)", "light"],
    ]);
  });

  it("judges appearance by the canvas drawn, over a declaration that contradicts it", async () => {
    const pkg = vsix({
      "package.json": json(
        manifest({
          contributes: {
            themes: [
              // Declared light, drawn dark: the status bar must still read on it.
              { label: "Misdeclared", uiTheme: "vs", path: "./themes/night.json" },
              // A light colour at 30% over black is a dark canvas.
              { label: "Faint", uiTheme: "vs", path: "./themes/faint.json" },
              // Only a pane surface, light, under a dark declaration.
              { label: "Bare", uiTheme: "hc-black", path: "./themes/bare.json" },
            ],
          },
        }),
      ),
      "themes/night.json": json({ colors: NIGHT }),
      "themes/faint.json": json({ colors: { "editor.background": "#fafafa4d" } }),
      "themes/bare.json": json({ colors: { "editorPane.background": "#fafafa" } }),
    });
    const theme = await (await install(served(pkg))).result;
    expect(theme.variants.map((v) => [v.label, v.appearance])).toEqual([
      ["Misdeclared", "dark"],
      ["Faint", "dark"],
      ["Bare", "light"],
    ]);
  });

  it("refuses an archive whose stored entry declares a size it does not have", async () => {
    const pkg = zipSync({
      "extension/package.json": [json(manifest()), { level: 0 }],
      "extension/themes/night.json": [json({ colors: NIGHT }), { level: 0 }],
    }).slice();
    // Rewrite the central directory's uncompressed size for the theme file.
    const view = new DataView(pkg.buffer);
    const name = strToU8("extension/themes/night.json");
    let patched = false;
    for (let at = 0; at + 46 < pkg.length && !patched; at += 1) {
      if (view.getUint32(at, true) !== 0x02014b50) continue;
      const length = view.getUint16(at + 28, true);
      const entry = pkg.subarray(at + 46, at + 46 + length);
      if (length === name.length && entry.every((byte, index) => byte === name[index])) {
        view.setUint32(at + 24, 16, true);
        patched = true;
      }
    }
    expect(patched).toBe(true);
    await expect((await install(served(pkg))).result).rejects.toMatchObject({
      code: "archive-unreadable",
    });
  });

  it("refuses a variant without an editor background", async () => {
    await expect(
      (await install(served(nightPackage({}, { "editor.foreground": "#e0e0e0" })))).result,
    ).rejects.toMatchObject({ code: "no-background" });
  });
});

describe("searching", () => {
  const entry = (name: string, files: Record<string, string>) => ({
    namespace: "acme",
    name,
    version: "1.0.0",
    displayName: `Acme ${name}`,
    files,
  });
  const trusted = (name: string) => ({
    download: `${API}/acme/${name}/1.0.0/file/acme.${name}-1.0.0.vsix`,
    sha256: `${API}/acme/${name}/1.0.0/file/acme.${name}-1.0.0.sha256`,
    icon: `${API}/acme/${name}/1.0.0/file/icon.png`,
  });

  function networkWith(extensions: unknown[], licences: Record<string, string> = {}) {
    return fakeNetwork((url) => {
      if (url.startsWith(`${API}/-/search?`)) return served(json({ extensions }));
      const name = /\/api\/acme\/(\w+)\/1\.0\.0\/file\/package\.json$/.exec(url)?.[1];
      if (!name) return undefined;
      return served(
        json({
          license: licences[name] ?? "MIT",
          contributes: { themes: [{ label: name, path: "./t.json" }] },
        }),
      );
    });
  }

  const search = (network: ReturnType<typeof fakeNetwork>, query = "night") =>
    searchThemes(createOpenVsxIo(network.platform).host, query, "relevance");

  it("asks Open VSX for 16 themes in the Themes category, without credentials", async () => {
    const network = networkWith([entry("good", trusted("good"))]);
    await searchThemes(createOpenVsxIo(network.platform).host, " Dracula ", "downloadCount");
    const url = new URL(network.requested[0]!);
    expect(`${url.origin}${url.pathname}`).toBe(`${API}/-/search`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: "Dracula",
      category: "Themes",
      sortBy: "downloadCount",
      sortOrder: "desc",
      size: "16",
    });
    expect(network.inits.every((init) => init.credentials === "omit")).toBe(true);
    expect(network.inits.every((init) => init.redirect === "manual")).toBe(true);
  });

  it("lists a theme with its licence, variants and icon URL", async () => {
    const network = networkWith([entry("good", trusted("good"))]);
    await expect(search(network)).resolves.toEqual([
      {
        id: "acme.good",
        name: "Acme good",
        publisher: "acme",
        description: "",
        version: "1.0.0",
        license: "MIT",
        downloads: 0,
        icon: trusted("good").icon,
        vsix: trusted("good").download,
        sha256: trusted("good").sha256,
        variants: ["good"],
      },
    ]);
  });

  it("keeps only open-vsx.org https file URLs and never requests anything else", async () => {
    const network = networkWith([
      entry("good", trusted("good")),
      entry("offsite", { ...trusted("offsite"), download: "https://evil.example/x.vsix" }),
      entry("lookalike", {
        ...trusted("lookalike"),
        sha256: "https://open-vsx.org.evil.example/x.sha256",
      }),
      entry("plain", {
        ...trusted("plain"),
        download: "http://open-vsx.org/api/acme/plain/1.0.0/file/x.vsix",
      }),
      entry("icon", { ...trusted("icon"), icon: "https://evil.example/icon.png" }),
    ]);
    const listings = await search(network);
    expect(listings.map((l) => l.id)).toEqual(["acme.good", "acme.icon"]);
    expect(listings.find((l) => l.id === "acme.icon")?.icon).toBeNull();
    expect(network.requested.every((url) => url.startsWith(`${API}/`))).toBe(true);
    expect(network.requested.some((url) => /offsite|lookalike|plain/.test(url))).toBe(false);
  });

  it("drops an entry whose namespace, name or version is not a path segment", async () => {
    const network = networkWith([
      entry("good", trusted("good")),
      { ...entry("dots", trusted("dots")), version: "../../x" },
    ]);
    expect((await search(network)).map((l) => l.id)).toEqual(["acme.good"]);
  });

  it("drops a theme whose manifest licence is not on the allowlist", async () => {
    const network = networkWith(
      [
        entry("good", trusted("good")),
        entry("gpl", trusted("gpl")),
        entry("none", trusted("none")),
      ],
      { gpl: "GPL-3.0", none: "" },
    );
    expect((await search(network)).map((l) => l.id)).toEqual(["acme.good"]);
  });

  it("returns at most 10 listings", async () => {
    const names = Array.from({ length: 16 }, (_, i) => `t${i}`);
    const network = networkWith(names.map((name) => entry(name, trusted(name))));
    expect(await search(network)).toHaveLength(10);
  });

  it("refuses oversize search results by declared length and by stream", async () => {
    const declared = fakeNetwork(() => ({
      chunks: [json({ extensions: [] })],
      length: 512 * 1024 + 1,
    }));
    await expect(search(declared)).rejects.toMatchObject({ code: "response-too-large" });
    const chunk = new Uint8Array(100 * 1024).fill(0x20);
    const streamed = fakeNetwork(() => ({ chunks: Array.from({ length: 20 }, () => chunk) }));
    await expect(search(streamed)).rejects.toMatchObject({ code: "response-too-large" });
    // Cancelled after the sixth 100 KiB chunk, not read to the end.
    expect(streamed.pulled).toBeLessThan(8);
  });

  it("refuses search results that are not JSON", async () => {
    const network = fakeNetwork(() => served(strToU8("<html>")));
    await expect(search(network)).rejects.toMatchObject({ code: "response-unreadable" });
  });

  it("drops a listing whose manifest is oversize, and says so when all are", async () => {
    const network = fakeNetwork((url) =>
      url.startsWith(`${API}/-/search?`)
        ? served(json({ extensions: [entry("big", trusted("big"))] }))
        : { chunks: [new Uint8Array(10)], length: 600 * 1024 },
    );
    await expect(search(network)).rejects.toMatchObject({ code: "details-unavailable" });
  });
});
