import {
  resolveArtist,
  type ArtistLookupHost,
  type RadioNetwork,
  type RadioStorage,
} from "@melonsmasher/noli-presentation/radio";

import type { TextFile } from "../../appearance/store";

/** How long a resolved (or unresolvable) artist link is reused (desktop: 24 h). */
export const ARTIST_CACHE_MS = 24 * 60 * 60 * 1000;
/** Oldest entries go first beyond this many artists. */
export const MAX_CACHED_ARTISTS = 500;
const REQUEST_AT_KEY = "local.artistRequestAt";

interface CachedArtist {
  readonly at: number;
  readonly href: string | null;
}

interface CacheFileContents {
  requestAt: number;
  artists: Record<string, CachedArtist>;
}

function parseCache(text: string | null): CacheFileContents {
  const empty: CacheFileContents = { requestAt: 0, artists: {} };
  if (text === null) return empty;
  try {
    const value = JSON.parse(text) as Partial<CacheFileContents> | null;
    const artists: Record<string, CachedArtist> = {};
    for (const [name, entry] of Object.entries(value?.artists ?? {})) {
      if (
        typeof entry?.at === "number" &&
        (entry.href === null ||
          (typeof entry.href === "string" && entry.href.startsWith("https://")))
      ) {
        artists[name] = { at: entry.at, href: entry.href };
      }
    }
    return {
      requestAt: typeof value?.requestAt === "number" ? value.requestAt : 0,
      artists,
    };
  } catch {
    return empty;
  }
}

/**
 * Artist links and the MusicBrainz pacing timestamp, in one cache file. It is
 * also the `RadioStorage` the shared lookup paces with: the last request time
 * persists, so a relaunch cannot send a second request within 1.1 s.
 */
export class ArtistCache implements RadioStorage {
  private contents: CacheFileContents;

  constructor(
    private readonly file: TextFile,
    private readonly now: () => number = Date.now,
    private readonly report: (message: string, error: unknown) => void = console.warn,
  ) {
    let text: string | null = null;
    try {
      text = file.read();
    } catch (error) {
      report("Radio artist cache could not be read", error);
    }
    this.contents = parseCache(text);
  }

  get(key: string, fallback: unknown): unknown {
    return key === REQUEST_AT_KEY ? this.contents.requestAt || fallback : fallback;
  }

  set(key: string, value: unknown): void {
    if (key !== REQUEST_AT_KEY || typeof value !== "number") return;
    this.contents.requestAt = value;
    this.save();
  }

  /** The cached link for `artist`: a URL, null (known unresolvable), or undefined (not cached or expired). */
  lookup(artist: string): string | null | undefined {
    const entry = this.contents.artists[artist];
    if (!entry || this.now() - entry.at >= ARTIST_CACHE_MS) return undefined;
    return entry.href;
  }

  remember(artist: string, href: string | null): void {
    const now = this.now();
    const kept = Object.entries(this.contents.artists)
      .filter(([name, entry]) => name !== artist && now - entry.at < ARTIST_CACHE_MS)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_CACHED_ARTISTS - 1);
    this.contents.artists = Object.fromEntries([[artist, { at: now, href }], ...kept]);
    this.save();
  }

  /** Forgets every artist link (Settings → Radio → Clear cache). Pacing is kept. */
  clear(): void {
    this.contents.artists = {};
    this.save();
  }

  private save() {
    try {
      this.file.write(JSON.stringify(this.contents));
    } catch (error) {
      this.report("Radio artist cache could not be saved", error);
    }
  }
}

/**
 * One in-process serial queue per lock name, standing in for desktop's
 * `navigator.locks`: tasks run one at a time in arrival order. A waiter whose
 * signal aborts leaves the queue without running its task.
 */
export function serialLock(): ArtistLookupHost["lock"] {
  const tails = new Map<string, Promise<void>>();
  return <T>(name: string, signal: AbortSignal, task: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    let release!: () => void;
    const turn = new Promise<void>((resolve) => (release = resolve));
    const previous = tails.get(name) ?? Promise.resolve();
    const tail = previous.then(() => turn);
    tails.set(name, tail);
    void tail.then(() => {
      if (tails.get(name) === tail) tails.delete(name);
    });
    return new Promise<T>((resolve, reject) => {
      // Waiting ends early on abort; the slot is then passed on without running.
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      void previous.then(async () => {
        signal.removeEventListener("abort", abort);
        try {
          if (signal.aborted) return;
          resolve(await task());
        } catch (error) {
          reject(error);
        } finally {
          release();
        }
      });
    });
  };
}

/**
 * Resolves `artist` to a profile link, cached for 24 h (including "none").
 * Never throws: metadata failures must not touch playback.
 */
export async function artistLink(
  artist: string,
  signal: AbortSignal,
  cache: ArtistCache,
  host: ArtistLookupHost,
): Promise<string | null> {
  const cached = cache.lookup(artist);
  if (cached !== undefined) return cached;
  try {
    const href = await resolveArtist(artist, signal, host);
    if (!signal.aborted) cache.remember(artist, href);
    return href;
  } catch {
    return null;
  }
}

const hosts = new WeakMap<ArtistCache, ArtistLookupHost>();

/**
 * The lookup host for `cache`: the radio's network, the cache's pacing
 * timestamp and one serial lock. Every lookup over the same cache gets the
 * same host, so overlapping lookups queue on one lock and MusicBrainz
 * requests stay at least 1.1 s apart.
 */
export function artistHost(network: RadioNetwork, cache: ArtistCache): ArtistLookupHost {
  let host = hosts.get(cache);
  if (!host) {
    host = { ...network, storage: cache, lock: serialLock() };
    hosts.set(cache, host);
  }
  return host;
}
