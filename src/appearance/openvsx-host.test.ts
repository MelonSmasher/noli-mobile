import {
  installTheme,
  searchThemes,
  type ThemeListing,
} from "@melonsmasher/noli-presentation/themes";
import { strToU8, zipSync } from "fflate";

import { toRecord, validRecord } from "../ui/theme";
import {
  API,
  fakeOpenVsx,
  json,
  listingFor,
  packageRoute,
  served,
  vsix,
  type FakeOpenVsx,
  type Served,
} from "./__fixtures__/vsix";
import { MAX_PACKAGE_BYTES, openVsxHost } from "./openvsx-host";

/**
 * The Open VSX guards as the phone runs them: the shared core
 * through the mobile host (streamed fetch for JSON, cache-file download for the
 * package). Each negative control expects the desktop's error text and has a
 * positive control next to it, so a guard that rejected everything would fail.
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
  const registry = fakeOpenVsx(await packageRoute(target, pkg, checksum));
  const result = installTheme(openVsxHost(registry.io, target.vsix), target);
  return { registry, result };
}

/** Every cache file the install created is gone, whatever happened. */
function expectNoCacheFiles(registry: FakeOpenVsx) {
  expect(registry.files.length).toBeGreaterThan(0);
  expect(registry.files.filter((file) => file.exists)).toEqual([]);
}

describe("installing through the mobile host", () => {
  it("installs a valid package, downloaded to the cache and deleted afterwards", async () => {
    const { registry, result } = await install(served(nightPackage()));
    const theme = await result;
    expect(theme.variants).toEqual([{ label: "Night", appearance: "dark", colors: NIGHT }]);
    expect(validRecord(toRecord(theme))).toBe(true);
    // The package went through the download path, JSON through fetch.
    expect(registry.files).toHaveLength(1);
    expectNoCacheFiles(registry);
  });

  it("rejects a package whose bytes do not match the published SHA-256", async () => {
    const { registry, result } = await install(
      served(nightPackage()),
      `${"0".repeat(64)}  acme.night-1.0.0.vsix`,
    );
    await expect(result).rejects.toThrow("That theme package failed its integrity check.");
    expectNoCacheFiles(registry);
  });

  it("rejects a malformed checksum", async () => {
    const short = await install(served(nightPackage()), "abc123");
    await expect(short.result).rejects.toThrow("That theme package failed its integrity check.");
    const notHex = await install(served(nightPackage()), `${"z".repeat(64)}\n`);
    await expect(notHex.result).rejects.toThrow("That theme package failed its integrity check.");
  });

  it("refuses an oversize package by its declared length and stops the download", async () => {
    const chunk = new Uint8Array(MiB);
    const pkg: Served = { chunks: Array.from({ length: 25 }, () => chunk), length: 25 * MiB };
    const { registry, result } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toThrow("The theme package is too large.");
    // Stopped on the first progress event: the declared length is over the cap.
    expect(registry.progress).toHaveLength(1);
    expectNoCacheFiles(registry);
  });

  it("refuses an oversize package by its streamed size when no length is declared", async () => {
    const chunk = new Uint8Array(MiB);
    const pkg: Served = { chunks: Array.from({ length: 64 }, () => chunk) };
    const { registry, result } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toThrow("The theme package is too large.");
    // Aborted mid-download just past 20 MiB, not after all 64.
    expect(registry.progress.at(-1)?.bytesWritten).toBe(MAX_PACKAGE_BYTES + MiB);
    expectNoCacheFiles(registry);
  });

  it("refuses a package that understates its length", async () => {
    const chunk = new Uint8Array(MiB);
    const pkg: Served = { chunks: Array.from({ length: 22 }, () => chunk), length: 1000 };
    const { registry, result } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toThrow("The theme package is too large.");
    expect(registry.progress.at(-1)?.bytesWritten).toBe(MAX_PACKAGE_BYTES + MiB);
    expectNoCacheFiles(registry);
  });

  it("lets a package of exactly 20 MiB through to the integrity check (positive control)", async () => {
    // Checksum mismatch proves the size gate let the full 20 MiB through to hashing.
    const pkg: Served = { chunks: [new Uint8Array(MAX_PACKAGE_BYTES)], length: MAX_PACKAGE_BYTES };
    const { registry, result } = await install(pkg, "0".repeat(64));
    await expect(result).rejects.toThrow("That theme package failed its integrity check.");
    expectNoCacheFiles(registry);
  });

  it("reports an HTTP error from the package download as the desktop does", async () => {
    const { registry, result } = await install({ status: 404, chunks: [] }, "0".repeat(64));
    await expect(result).rejects.toThrow("Open VSX could not provide the theme package.");
    expect(registry.files.filter((file) => file.exists)).toEqual([]);
  });

  it("deletes the partial download when the caller cancels", async () => {
    const registry = fakeOpenVsx(
      await packageRoute(listing, { chunks: [new Uint8Array(10), new Uint8Array(10)] }),
    );
    const controller = new AbortController();
    const reason = new Error("closed");
    const pending = installTheme(
      openVsxHost(registry.io, listing.vsix),
      listing,
      controller.signal,
    );
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(registry.files.filter((file) => file.exists)).toEqual([]);
  });

  it("rejects an oversize checksum file (256 B cap)", async () => {
    const pkg = nightPackage();
    const registry = fakeOpenVsx((url) =>
      url === listing.vsix
        ? served(pkg)
        : url === listing.sha256
          ? served(new Uint8Array(257))
          : undefined,
    );
    await expect(installTheme(openVsxHost(registry.io, listing.vsix), listing)).rejects.toThrow(
      "The package checksum is too large.",
    );
  });

  it("refuses a file over 2 MiB inside the package", async () => {
    const big = vsix({
      "package.json": json(manifest()),
      "themes/night.json": json({ colors: NIGHT }),
      "themes/huge.json": new Uint8Array(2 * MiB + 1).fill(0x20),
    });
    await expect((await install(served(big))).result).rejects.toThrow(
      "That theme package could not be opened.",
    );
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
    // Entries declaring 2 MiB each uncompressed in the central directory: the
    // unzip filter sums declared sizes before inflating anything.
    const padded = (pads: number) => {
      const entries: Record<string, Uint8Array> = {
        "extension/package.json": json(manifest()),
        "extension/themes/night.json": json({ colors: NIGHT }),
      };
      for (let i = 0; i < pads; i++) entries[`extension/themes/pad${i}.json`] = strToU8("{}");
      const zip = zipSync(entries, { level: 0 }).slice();
      const view = new DataView(zip.buffer);
      let central = zip.byteLength - 22;
      while (view.getUint32(central, true) !== 0x06054b50) central -= 1;
      let offset = view.getUint32(central + 16, true);
      for (let i = view.getUint16(central + 10, true); i > 0; i--) {
        const nameLength = view.getUint16(offset + 28, true);
        const name = new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength));
        if (name.includes("/pad")) view.setUint32(offset + 24, 2 * MiB, true);
        offset +=
          46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
      }
      return zip;
    };
    // 31 × 2 MiB plus the theme stays under 64 MiB; 32 × 2 MiB plus the theme does not.
    await expect((await install(served(padded(31)))).result).resolves.toMatchObject({
      id: "acme.night",
    });
    await expect((await install(served(padded(32)))).result).rejects.toThrow(
      "That theme package could not be opened.",
    );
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
    await expect((await install(served(chain(9)))).result).rejects.toThrow(
      "Theme includes are nested too deeply.",
    );
  });

  it.each([
    ["a ../ escape", "../../outside.json", "A theme path escapes the extension package."],
    ["an absolute path", "/etc/theme.json", "A theme path is not a safe relative path."],
    ["a drive path", "C:\\themes\\night.json", "A theme path is not a safe relative path."],
    ["a NUL byte", "./themes/night.json\0.png", "A theme path is not a safe relative path."],
    [
      "an over-long path",
      `./${"a/".repeat(512)}night.json`,
      "A theme path is not a safe relative path.",
    ],
  ])("refuses %s in a theme path", async (_name, path, message) => {
    const pkg = vsix({
      "package.json": json(manifest({ contributes: { themes: [{ label: "Night", path }] } })),
      "themes/night.json": json({ colors: NIGHT }),
    });
    await expect((await install(served(pkg))).result).rejects.toThrow(message);
  });

  it("refuses a package licence outside the allowlist even with a valid checksum", async () => {
    await expect(
      (await install(served(nightPackage({ license: "GPL-3.0" })))).result,
    ).rejects.toThrow("That package does not have a supported open-source license.");
  });

  it.each([
    ["publisher", { publisher: "mallory" }],
    ["name", { name: "day" }],
    ["version", { version: "1.0.1" }],
  ])("refuses a manifest whose %s does not match the listing", async (_field, overrides) => {
    await expect((await install(served(nightPackage(overrides)))).result).rejects.toThrow(
      "That package does not match the selected theme.",
    );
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
    expect(validRecord(toRecord(forty))).toBe(true);
    await expect((await install(served(many(41)))).result).rejects.toThrow(
      "That extension contains too many theme variants.",
    );
  });

  it("refuses a variant without an editor background", async () => {
    await expect(
      (await install(served(nightPackage({}, { "editor.foreground": "#e0e0e0" })))).result,
    ).rejects.toThrow("A theme has no editor background to build a palette from.");
  });
});

describe("searching through the mobile host", () => {
  const entry = (name: string, files: Record<string, string>) => ({
    namespace: "acme",
    name,
    version: "1.0.0",
    files,
  });
  const trusted = (name: string) => ({
    download: `${API}/acme/${name}/1.0.0/file/acme.${name}-1.0.0.vsix`,
    sha256: `${API}/acme/${name}/1.0.0/file/acme.${name}-1.0.0.sha256`,
    icon: `${API}/acme/${name}/1.0.0/file/icon.png`,
  });

  function registryWith(extensions: unknown[], licences: Record<string, string> = {}) {
    return fakeOpenVsx((url) => {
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

  it("asks Open VSX for 16 themes in the Themes category", async () => {
    const registry = registryWith([entry("good", trusted("good"))]);
    await searchThemes(openVsxHost(registry.io), " Dracula ", "downloadCount");
    const url = new URL(registry.requested[0]!);
    expect(`${url.origin}${url.pathname}`).toBe(`${API}/-/search`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: "Dracula",
      category: "Themes",
      sortBy: "downloadCount",
      sortOrder: "desc",
      size: "16",
    });
  });

  it("keeps only open-vsx.org https package URLs and never requests anything else", async () => {
    const registry = registryWith([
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
    const listings = await searchThemes(openVsxHost(registry.io), "night", "relevance");
    expect(listings.map((l) => l.id)).toEqual(["acme.good", "acme.icon"]);
    expect(listings.find((l) => l.id === "acme.icon")?.icon).toBeNull();
    expect(registry.requested.every((url) => url.startsWith(`${API}/`))).toBe(true);
    expect(registry.requested.some((url) => /offsite|lookalike|plain/.test(url))).toBe(false);
  });

  it("drops a theme whose manifest licence is not on the allowlist", async () => {
    const registry = registryWith(
      [
        entry("good", trusted("good")),
        entry("gpl", trusted("gpl")),
        entry("none", trusted("none")),
      ],
      { gpl: "GPL-3.0", none: "" },
    );
    const listings = await searchThemes(openVsxHost(registry.io), "night", "relevance");
    expect(listings.map((l) => l.id)).toEqual(["acme.good"]);
  });

  it("returns at most 10 listings", async () => {
    const names = Array.from({ length: 16 }, (_, i) => `t${i}`);
    const registry = registryWith(names.map((name) => entry(name, trusted(name))));
    expect(await searchThemes(openVsxHost(registry.io), "night", "rating")).toHaveLength(10);
  });

  it("refuses oversize search results by declared length and by stream", async () => {
    const declared = fakeOpenVsx(() => ({
      chunks: [json({ extensions: [] })],
      length: 512 * 1024 + 1,
    }));
    await expect(searchThemes(openVsxHost(declared.io), "night", "relevance")).rejects.toThrow(
      "The search results is too large.",
    );
    const chunk = new Uint8Array(100 * 1024).fill(0x20);
    const streamed = fakeOpenVsx(() => ({ chunks: Array.from({ length: 20 }, () => chunk) }));
    await expect(searchThemes(openVsxHost(streamed.io), "night", "relevance")).rejects.toThrow(
      "The search results is too large.",
    );
    // Cancelled after the sixth 100 KiB chunk, not read to the end.
    expect(streamed.pulled).toBeLessThan(8);
  });

  it("drops a listing whose manifest is oversize, and says so when all are", async () => {
    const registry = fakeOpenVsx((url) =>
      url.startsWith(`${API}/-/search?`)
        ? served(json({ extensions: [entry("big", trusted("big"))] }))
        : { chunks: [new Uint8Array(10)], length: 600 * 1024 },
    );
    await expect(searchThemes(openVsxHost(registry.io), "night", "relevance")).rejects.toThrow(
      "Open VSX theme details are unavailable right now.",
    );
  });
});
