import { describe, expect, it, vi } from "vite-plus/test";
import { validStation } from "./core";

import { memoryFile } from "./network.test-support";
import {
  DEFAULT_SETTINGS,
  MAX_SETTINGS_BYTES,
  parseSettings,
  serializeSettings,
  SettingsStore,
} from "./settings";
import {
  clampVolume,
  cleanFavorites,
  cleanStation,
  DEFAULT_STATION,
  nextStation,
  pickerStations,
  PRESETS,
  savableResults,
  stationQueue,
  toggleFavorite,
  type Station,
} from "./stations";

const station = (id: string, url = `https://radio.example/${id}.mp3`): Station => ({
  id,
  name: `Station ${id}`,
  url,
});

describe("presets", () => {
  it("are the ten desktop stations, the first being the default", () => {
    expect(PRESETS.map((item) => item.id)).toEqual([
      "chillsynth",
      "nightride",
      "darksynth",
      "spacesynth",
      "paradise-main",
      "paradise-mellow",
      "weqx",
      "kexp",
      "fluxfm-chillhop",
      "eve-radio",
    ]);
    expect(DEFAULT_STATION).toBe(PRESETS[0]);
    expect(DEFAULT_SETTINGS.station).toBe(PRESETS[0]);
  });

  it.each(PRESETS.map((item) => [item.id, item] as const))(
    "%s streams over credential-free HTTPS, not HLS, with an HTTPS homepage",
    (_id, preset) => {
      expect(validStation(preset)).toBe(true);
      const url = new URL(preset.url);
      expect(url.protocol).toBe("https:");
      expect(url.username + url.password).toBe("");
      expect(url.pathname).not.toMatch(/\.m3u8$/);
      expect(new URL(preset.homepage!).protocol).toBe("https:");
      expect(cleanStation(preset)).toEqual({ ...preset });
    },
  );
});

describe("stored stations", () => {
  it("rejects anything that is not a credential-free HTTPS station", () => {
    expect(cleanStation(null)).toBeNull();
    expect(cleanStation({ id: "x", name: "X", url: "http://radio.example/x" })).toBeNull();
    expect(cleanStation({ id: "x", name: "X", url: "https://u:p@radio.example/x" })).toBeNull();
    expect(cleanStation({ id: 1, name: "X", url: "https://radio.example/x" })).toBeNull();
    expect(cleanStation({ id: "x", url: "https://radio.example/x" })).toBeNull();
  });

  it("keeps only an HTTPS homepage, since it opens in the browser", () => {
    const base = { id: "x", name: "X", url: "https://radio.example/x" };
    expect(cleanStation({ ...base, homepage: "javascript:alert(1)" })?.homepage).toBeNull();
    expect(cleanStation({ ...base, homepage: "http://radio.example" })?.homepage).toBeNull();
    expect(cleanStation({ ...base, homepage: "https://radio.example/" })?.homepage).toBe(
      "https://radio.example/",
    );
    expect(cleanStation({ ...base, extra: "dropped" })).not.toHaveProperty("extra");
  });

  it("dedupes favourites by id and URL and drops invalid ones", () => {
    const favorites = cleanFavorites([
      station("a"),
      { id: "a", name: "Again", url: "https://radio.example/other" },
      { id: "c", name: "Same URL", url: station("a").url },
      { id: "bad", name: "Bad", url: "ftp://radio.example" },
      station("b"),
    ]);
    expect(favorites.map((item) => item.id)).toEqual(["a", "b"]);
    expect(cleanFavorites("not a list")).toEqual([]);
  });

  it.each([
    [undefined, 25],
    [Number.NaN, 25],
    ["50", 25],
    [-10, 0],
    [140, 100],
    [42.5, 42.5],
  ])("clamps volume %p to %p", (value, expected) => {
    expect(clampVolume(value)).toBe(expected);
  });
});

describe("settings file", () => {
  it("round-trips and re-validates what it loads", () => {
    const saved = {
      enabled: true,
      disclosureAccepted: true,
      favorites: [station("a")],
      station: station("b"),
      volume: 60,
    };
    expect(parseSettings(serializeSettings(saved))).toEqual({
      ...saved,
      favorites: [{ ...station("a"), homepage: null }],
      station: { ...station("b"), homepage: null },
    });
    const tampered = JSON.stringify({
      format: 1,
      enabled: "yes",
      favorites: [{ id: "x", name: "X", url: "http://plain.example" }],
      station: { id: "y", name: "Y", url: "https://user:pw@radio.example" },
      volume: 900,
    });
    expect(parseSettings(tampered)).toEqual({ ...DEFAULT_SETTINGS, volume: 100 });
  });

  it("starts off, unaccepted, on the first preset at 25 when missing, malformed or newer", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("{")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings(JSON.stringify({ format: 2, enabled: true }))).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toMatchObject({
      enabled: false,
      disclosureAccepted: false,
      volume: 25,
    });
  });

  it("keeps working from memory when the file cannot be read or written", () => {
    const report = vi.fn();
    const store = new SettingsStore(
      {
        read: () => {
          throw new Error("denied");
        },
        write: () => {
          throw new Error("read-only");
        },
      },
      report,
    );
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    expect(store.update({ volume: 40 }).volume).toBe(40);
    expect(store.get().volume).toBe(40);
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("writes every change through", () => {
    const file = memoryFile();
    new SettingsStore(file).update({ enabled: true });
    expect(new SettingsStore(file).get().enabled).toBe(true);
  });

  it("refuses a change past the size budget and keeps the saved favourites", () => {
    const file = memoryFile();
    const reports: string[] = [];
    const store = new SettingsStore(file, (message) => reports.push(message));
    const favorite = (index: number) => ({
      id: `station-${index}`,
      name: "N".repeat(120),
      url: `https://radio.example/${"s".repeat(900)}/${index}`,
      description: "D".repeat(200),
      homepage: `https://radio.example/${"h".repeat(900)}/${index}`,
    });
    const kept = Array.from({ length: 50 }, (_, index) => favorite(index));
    store.update({ favorites: kept });
    store.update({ favorites: Array.from({ length: 200 }, (_, index) => favorite(index)) });
    expect(reports).toEqual(["Radio settings are full; the change was not saved"]);
    expect(new SettingsStore(file).get().favorites).toHaveLength(50);
    // Turning Radio on and off always fits, however full the favourites are.
    store.update({ enabled: true });
    expect(store.update({ enabled: false }).enabled).toBe(false);
    expect(new SettingsStore(file).get().enabled).toBe(false);
  });

  it("still turns Radio off once favourites have filled the budget", () => {
    const file = memoryFile();
    const store = new SettingsStore(file, () => {});
    store.update({ enabled: true });
    const favorite = (index: number) => ({
      id: `station-${index}`,
      name: "N".repeat(120),
      url: `https://radio.example/${"s".repeat(900)}/${index}`,
      description: "D".repeat(200),
      homepage: `https://radio.example/${"h".repeat(900)}/${index}`,
    });
    // Add favourites one at a time until the store refuses the next one.
    let count = 0;
    while (
      store.update({ favorites: [...store.get().favorites, favorite(count)] }).favorites.length >
      count
    ) {
      count += 1;
    }
    expect(count).toBeGreaterThan(50);
    // Room is left for the flags, volume and station, which always save.
    expect(serializeSettings(store.get()).length).toBeLessThanOrEqual(
      MAX_SETTINGS_BYTES - 8 * 1024,
    );
    expect(store.update({ enabled: false }).enabled).toBe(false);
    const reread = new SettingsStore(file).get();
    expect([reread.enabled, reread.favorites.length]).toEqual([false, count]);
  });

  it("bounds a station's fields and drops one whose id or stream URL is oversized", () => {
    const long = cleanStation({
      id: "x",
      name: "N".repeat(500),
      url: "https://radio.example/stream",
      description: "D".repeat(500),
      provider: "P".repeat(500),
    });
    expect([long?.name.length, long?.description?.length, long?.provider?.length]).toEqual([
      120, 200, 80,
    ]);
    expect(
      cleanStation({ id: "x", name: "n", url: `https://radio.example/${"s".repeat(1100)}` }),
    ).toBeNull();
    expect(
      cleanStation({ id: "i".repeat(200), name: "n", url: "https://radio.example/s" }),
    ).toBeNull();
  });
});

describe("next station", () => {
  it("walks favourites, then presets, then a station that is neither, and wraps", () => {
    const favorites = [station("fav-1"), PRESETS[3]!, station("fav-2")];
    const order = stationQueue(favorites, station("searched")).map((item) => item.id);
    expect(order).toEqual([
      "fav-1",
      "spacesynth",
      "fav-2",
      ...PRESETS.filter((item) => item.id !== "spacesynth").map((item) => item.id),
      "searched",
    ]);
    expect(nextStation(favorites, station("fav-1")).id).toBe("spacesynth");
    expect(nextStation(favorites, PRESETS[3]!).id).toBe("fav-2");
    expect(nextStation(favorites, PRESETS[9]!).id).toBe("fav-1");
    expect(nextStation(favorites, station("searched")).id).toBe("fav-1");
    expect(nextStation([], PRESETS[0]!).id).toBe(PRESETS[1]!.id);
  });

  it("matches the current station by URL as well as id", () => {
    const renamed = { ...PRESETS[0]!, id: "other-id" };
    expect(nextStation([], renamed).id).toBe(PRESETS[1]!.id);
  });
});

describe("favourites and the picker", () => {
  it("toggles a favourite by id or URL", () => {
    const added = toggleFavorite([], station("a"));
    expect(added.map((item) => item.id)).toEqual(["a"]);
    expect(toggleFavorite(added, { ...station("z"), url: station("a").url })).toEqual([]);
  });

  it("lists favourites, presets and results once each, filtered by name, description or provider", () => {
    const results = [station("r1"), { ...PRESETS[0]!, id: "dupe" }];
    const all = pickerStations([station("a")], results, "");
    expect(all.map((item) => item.id)).toEqual(["a", ...PRESETS.map((item) => item.id), "r1"]);
    expect(pickerStations([], [], "paradise").map((item) => item.id)).toEqual([
      "paradise-main",
      "paradise-mellow",
    ]);
    expect(pickerStations([], [], "  SEATTLE ").map((item) => item.id)).toEqual(["kexp"]);
  });
});

describe("search results", () => {
  it("leave out a station too long to save, so every star shown can be set", () => {
    const long = station("long", `https://radio.example/${"x".repeat(1100)}.mp3`);
    const longId = station("i".repeat(200));
    expect(
      savableResults([station("a"), long, longId, station("b")]).map((item) => item.id),
    ).toEqual(["a", "b"]);
  });
});
