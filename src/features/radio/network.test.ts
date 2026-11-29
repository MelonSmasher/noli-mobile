import type * as Radio from "@melonsmasher/noli-presentation/radio";

import { fakeNetwork, hang, json, memoryFile } from "./__fixtures__/network";
import { ARTIST_CACHE_MS, ArtistCache, artistHost, artistLink, serialLock } from "./artists";
import { fetchTrack, statusEndpoint } from "./now-playing";
import { PRESETS } from "./stations";

/** A fresh copy of the package: station search discovers its mirrors once per process. */
function freshRadio(): typeof Radio {
  let radio: typeof Radio | undefined;
  jest.isolateModules(() => {
    radio = jest.requireActual<typeof Radio>("@melonsmasher/noli-presentation/radio");
  });
  return radio!;
}

const row = (uuid: string, url: unknown, extra: Record<string, unknown> = {}) => ({
  stationuuid: uuid,
  name: ` Station ${uuid} `,
  url_resolved: url,
  homepage: "https://station.example/",
  tags: "synth,retro,night",
  ...extra,
});

describe("station search", () => {
  it("discovers mirrors, keeps only api.radio-browser.info names, and queries by votes", async () => {
    const { searchStations } = freshRadio();
    const network = fakeNetwork(async (url) =>
      url.endsWith("/json/servers")
        ? json([
            { name: "fi1.api.radio-browser.info" },
            { name: "evil.example" },
            { name: "x.api.radio-browser.info.evil.example" },
            { name: "UPPER.api.radio-browser.info" },
          ])
        : json([]),
    );
    await searchStations("night", new AbortController().signal, network);
    expect(network.requests[0]!.url).toBe("https://de1.api.radio-browser.info/json/servers");
    const search = new URL(network.requests[1]!.url);
    expect(search.origin).toBe("https://fi1.api.radio-browser.info");
    expect(search.pathname).toBe("/json/stations/search");
    expect(Object.fromEntries(search.searchParams)).toEqual({
      name: "night",
      limit: "60",
      hidebroken: "true",
      order: "votes",
      reverse: "true",
    });
    for (const request of network.requests) expect(request.init.credentials).toBe("omit");
  });

  it("keeps HTTPS, credential-free, non-HLS streams once per URL", async () => {
    const { searchStations } = freshRadio();
    const network = fakeNetwork(async (url) =>
      url.endsWith("/json/servers")
        ? json([{ name: "de1.api.radio-browser.info" }])
        : json([
            row("ok", "https://radio.example/ok.mp3"),
            row("plain", "http://radio.example/plain.mp3"),
            row("creds", "https://user:pw@radio.example/creds.mp3"),
            row("hls", "https://radio.example/live.m3u8", { hls: 1 }),
            row("dupe", "https://radio.example/ok.mp3"),
            row("garbage", "not a url"),
            row("", "https://radio.example/no-id.mp3"),
            row("homepage", "https://radio.example/h.mp3", { homepage: "http://insecure.example" }),
          ]),
    );
    const stations = await searchStations("x", new AbortController().signal, network);
    expect(stations).toEqual([
      {
        id: "ok",
        name: "Station ok",
        url: "https://radio.example/ok.mp3",
        provider: "Radio Browser",
        description: "synth · retro",
        homepage: "https://station.example/",
      },
      {
        id: "homepage",
        name: "Station homepage",
        url: "https://radio.example/h.mp3",
        provider: "Radio Browser",
        description: "synth · retro",
        homepage: null,
      },
    ]);
  });

  it("tries at most three mirrors, then reports the directory unavailable", async () => {
    const { searchStations } = freshRadio();
    const names = ["a", "b", "c", "d"].map((name) => ({ name: `${name}.api.radio-browser.info` }));
    const network = fakeNetwork(async (url) =>
      url.endsWith("/json/servers") ? json(names) : json({}, 503),
    );
    await expect(searchStations("x", new AbortController().signal, network)).rejects.toThrow(
      "Directory unavailable",
    );
    expect(network.requests.filter((request) => request.url.includes("/search?"))).toHaveLength(3);
  });

  it("gives up on a mirror after 10 s", async () => {
    jest.useFakeTimers();
    try {
      const { searchStations } = freshRadio();
      const network = fakeNetwork(async (url, init) =>
        url.endsWith("/json/servers") ? json([{ name: "de1.api.radio-browser.info" }]) : hang(init),
      );
      const result = searchStations("x", new AbortController().signal, network);
      const settled = expect(result).rejects.toThrow("Directory unavailable");
      await jest.advanceTimersByTimeAsync(9_999);
      expect(network.requests).toHaveLength(2);
      await jest.advanceTimersByTimeAsync(1);
      await settled;
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("now playing", () => {
  it("polls Icecast only for Nightride and EVE Radio", () => {
    expect(statusEndpoint(PRESETS[0]!)).toBe("https://stream.nightride.fm/status-json.xsl");
    expect(statusEndpoint(PRESETS.find((item) => item.id === "eve-radio")!)).toBe(
      "https://media01.gamingnow.net:8010/status-json.xsl",
    );
    expect(statusEndpoint(PRESETS.find((item) => item.id === "kexp")!)).toBeNull();
  });

  it("reads the source whose listenurl ends in the stream path", async () => {
    const network = fakeNetwork(async () =>
      json({
        icestats: {
          source: [
            { listenurl: "https://stream.nightride.fm/nightride.mp3", title: "Wrong - Station" },
            { listenurl: "http://internal:8000/chillsynth.mp3", title: "Kavinsky – Nightcall" },
          ],
        },
      }),
    );
    const credit = await fetchTrack(PRESETS[0]!, new AbortController().signal, network);
    expect(credit).toEqual({ artist: "Kavinsky", title: "Nightcall" });
    expect(network.requests[0]!.init.credentials).toBe("omit");
    const kexp = PRESETS.find((item) => item.id === "kexp")!;
    expect(await fetchTrack(kexp, new AbortController().signal, network)).toBeNull();
    expect(network.requests).toHaveLength(1);
  });

  it("splits 'Artist - Title' only when an explicit artist matches the prefix", () => {
    const { trackCredit } = freshRadio();
    expect(trackCredit({ title: " Kavinsky - Nightcall " })).toEqual({
      artist: "Kavinsky",
      title: "Nightcall",
    });
    expect(trackCredit({ title: "Kavinsky – Nightcall", artist: "Kavinsky" })).toEqual({
      artist: "Kavinsky",
      title: "Nightcall",
    });
    expect(trackCredit({ title: "Live - Set", metadata: { artist: "Someone" } })).toEqual({
      artist: "Someone",
      title: "Live - Set",
    });
    expect(trackCredit({ title: "Untitled" })).toEqual({ artist: "", title: "Untitled" });
    expect(trackCredit(undefined)).toEqual({ artist: "", title: "" });
  });
});

const MBID = "f22942a1-6f70-4f48-866e-238cb2308fbd";
const apple = (results: unknown[]) => json({ results });
const mbArtist = (name: string, score = 100, id = MBID) => ({ id, name, score });

function artistNetwork(handlers: {
  itunes?: () => Promise<Radio.RadioResponse>;
  search?: () => Promise<Radio.RadioResponse>;
  profile?: () => Promise<Radio.RadioResponse>;
}) {
  return fakeNetwork(async (url) => {
    if (url.startsWith("https://itunes.apple.com/search?"))
      return (handlers.itunes ?? (async () => apple([])))();
    if (url.startsWith("https://musicbrainz.org/ws/2/artist/?"))
      return (handlers.search ?? (async () => json({ artists: [] })))();
    if (url.startsWith(`https://musicbrainz.org/ws/2/artist/${MBID}?`))
      return (handlers.profile ?? (async () => json({ relations: [] })))();
    throw new Error(`unexpected ${url}`);
  });
}

describe("artist links", () => {
  const resolve = (
    network: Radio.RadioNetwork,
    name: string,
    cache = new ArtistCache(memoryFile()),
  ) => artistLink(name, new AbortController().signal, cache, artistHost(network, cache));

  it("takes Apple Music for exactly one exact match, without tracking parameters", async () => {
    const network = artistNetwork({
      itunes: async () =>
        apple([
          {
            wrapperType: "artist",
            artistName: "kavinsky ",
            artistLinkUrl: "https://music.apple.com/us/artist/kavinsky/185853?uo=4",
          },
          {
            wrapperType: "track",
            artistName: "Kavinsky",
            artistLinkUrl: "https://music.apple.com/us/artist/x/1",
          },
        ]),
    });
    expect(await resolve(network, "Kavinsky")).toBe(
      "https://music.apple.com/us/artist/kavinsky/185853",
    );
    const itunes = new URL(network.requests[0]!.url);
    expect(Object.fromEntries(itunes.searchParams)).toEqual({
      term: "Kavinsky",
      entity: "musicArtist",
      limit: "10",
    });
    expect(network.requests).toHaveLength(1);
  });

  it("gives no link when Apple lists the name twice", async () => {
    const twice = {
      wrapperType: "artist",
      artistName: "Echo",
      artistLinkUrl: "https://music.apple.com/us/artist/echo/1",
    };
    const network = artistNetwork({
      itunes: async () =>
        apple([twice, { ...twice, artistLinkUrl: "https://music.apple.com/us/artist/echo/2" }]),
    });
    expect(await resolve(network, "Echo")).toBeNull();
    expect(network.requests).toHaveLength(1);
  });

  it("falls back to MusicBrainz and ranks Spotify over Bandcamp over a homepage", async () => {
    const network = artistNetwork({
      search: async () => json({ artists: [mbArtist("Lazerhawk")] }),
      profile: async () =>
        json({
          relations: [
            { type: "official homepage", url: { resource: "https://lazerhawk.example/" } },
            { type: "bandcamp", url: { resource: "https://lazerhawk.bandcamp.com/" } },
            {
              type: "free streaming",
              url: { resource: "https://open.spotify.com/artist/0123456789abcdefABCDEF" },
            },
            {
              type: "free streaming",
              ended: true,
              url: { resource: "https://open.spotify.com/artist/ZZZZZZZZZZZZZZZZZZZZZZ" },
            },
          ],
        }),
    });
    jest.useFakeTimers();
    try {
      const link = resolve(network, "Lazerhawk");
      // The profile request waits out MusicBrainz's 1.1 s pacing.
      await jest.advanceTimersByTimeAsync(1_100);
      expect(await link).toBe("https://open.spotify.com/artist/0123456789abcdefABCDEF");
    } finally {
      jest.useRealTimers();
    }
    const search = network.requests.find((request) => request.url.includes("/artist/?"))!;
    expect(search.init.headers?.["User-Agent"]).toMatch(/^NoliRadio\//);
    expect(search.init.credentials).toBe("omit");
  });

  it.each([
    [
      "five results",
      [mbArtist("Perturbator"), ...[1, 2, 3, 4].map((n) => mbArtist(`Other ${n}`, 40))],
    ],
    ["a score under 100", [mbArtist("Perturbator", 99)]],
    [
      "two exact names",
      [
        mbArtist("Perturbator"),
        mbArtist("perturbator", 100, "a".repeat(8) + "-0000-0000-0000-" + "0".repeat(12)),
      ],
    ],
    ["an invalid MBID", [mbArtist("Perturbator", 100, "not-an-mbid")]],
  ])("rejects a MusicBrainz match with %s", async (_case, artists) => {
    const network = artistNetwork({ search: async () => json({ artists }) });
    expect(await resolve(network, "Perturbator")).toBeNull();
    expect(network.requests.some((request) => request.url.includes(`/artist/${MBID}?`))).toBe(
      false,
    );
  });

  it("paces MusicBrainz requests at least 1.1 s apart, also across a relaunch", async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    try {
      const file = memoryFile();
      const network = artistNetwork({
        search: async () => json({ artists: [mbArtist("Gunship")] }),
        profile: async () => json({ relations: [] }),
      });
      const first = resolve(network, "Gunship", new ArtistCache(file));
      await jest.advanceTimersByTimeAsync(5_000);
      await first;
      // A new cache over the same file: the persisted timestamp still paces.
      const second = resolve(network, "Gunship Again", new ArtistCache(file));
      await jest.advanceTimersByTimeAsync(5_000);
      await second;
      const musicbrainz = network.requests.filter((request) =>
        request.url.startsWith("https://musicbrainz.org/"),
      );
      expect(musicbrainz.length).toBeGreaterThanOrEqual(3);
      for (let index = 1; index < musicbrainz.length; index++) {
        expect(musicbrainz[index]!.at - musicbrainz[index - 1]!.at).toBeGreaterThanOrEqual(1_100);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps overlapping lookups over one cache at least 1.1 s apart", async () => {
    jest.useFakeTimers({ now: 2_000_000 });
    try {
      const cache = new ArtistCache(memoryFile());
      // "Gunship" matches, so its lookup makes a second (profile) request and
      // waits out the pacing between them; "Other" starts during that wait.
      const network = artistNetwork({
        search: async () => json({ artists: [mbArtist("Gunship")] }),
        profile: async () => json({ relations: [] }),
      });
      const first = artistLink(
        "Gunship",
        new AbortController().signal,
        cache,
        artistHost(network, cache),
      );
      await jest.advanceTimersByTimeAsync(500);
      const second = artistLink(
        "Other",
        new AbortController().signal,
        cache,
        artistHost(network, cache),
      );
      await jest.advanceTimersByTimeAsync(10_000);
      await Promise.all([first, second]);
      const musicbrainz = network.requests.filter((request) =>
        request.url.startsWith("https://musicbrainz.org/"),
      );
      expect(musicbrainz).toHaveLength(3);
      for (let index = 1; index < musicbrainz.length; index++) {
        expect(musicbrainz[index]!.at - musicbrainz[index - 1]!.at).toBeGreaterThanOrEqual(1_100);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("reuses a link (or its absence) for 24 hours", async () => {
    jest.useFakeTimers({ now: 5_000_000 });
    try {
      const cache = new ArtistCache(memoryFile());
      const network = artistNetwork({
        itunes: async () =>
          apple([
            {
              wrapperType: "artist",
              artistName: "Com Truise",
              artistLinkUrl: "https://music.apple.com/us/artist/com-truise/1",
            },
          ]),
      });
      expect(await resolve(network, "Com Truise", cache)).toBe(
        "https://music.apple.com/us/artist/com-truise/1",
      );
      jest.setSystemTime(5_000_000 + ARTIST_CACHE_MS - 1);
      expect(await resolve(network, "Com Truise", cache)).toBe(
        "https://music.apple.com/us/artist/com-truise/1",
      );
      expect(network.requests).toHaveLength(1);
      jest.setSystemTime(5_000_000 + ARTIST_CACHE_MS);
      await resolve(network, "Com Truise", cache);
      expect(network.requests).toHaveLength(2);
      cache.clear();
      expect(cache.lookup("Com Truise")).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it("never throws: a failing lookup gives no link", async () => {
    const network = artistNetwork({
      itunes: async () => json({}, 500),
      search: async () => json({}, 503),
    });
    expect(await resolve(network, "Anyone")).toBeNull();
  });
});

describe("serial lock", () => {
  it("runs tasks one at a time in order and skips a waiter that aborts", async () => {
    const lock = serialLock();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const first = lock("l", new AbortController().signal, async () => {
      events.push("first start");
      await new Promise<void>((resolve) => (releaseFirst = resolve));
      events.push("first end");
      return 1;
    });
    const aborted = new AbortController();
    const skipped = lock("l", aborted.signal, async () => {
      events.push("skipped ran");
      return 2;
    });
    const third = lock("l", new AbortController().signal, async () => {
      events.push("third");
      return 3;
    });
    await Promise.resolve();
    aborted.abort(new Error("gone"));
    await expect(skipped).rejects.toThrow("gone");
    releaseFirst();
    expect(await first).toBe(1);
    expect(await third).toBe(3);
    expect(events).toEqual(["first start", "first end", "third"]);
  });

  it("is not blocked by a task that failed", async () => {
    const lock = serialLock();
    await expect(
      lock("l", new AbortController().signal, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await lock("l", new AbortController().signal, async () => "next")).toBe("next");
  });
});
