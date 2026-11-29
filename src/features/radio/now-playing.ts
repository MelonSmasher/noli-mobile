import {
  fetchJson,
  trackCredit,
  type RadioNetwork,
  type Station,
} from "@melonsmasher/noli-presentation/radio";

/** Icecast status is polled this often while playing (desktop `RadioBar.svelte`). */
export const NOW_PLAYING_POLL_MS = 25_000;

export interface TrackCredit {
  readonly artist: string;
  readonly title: string;
}

export const NO_CREDIT: TrackCredit = { artist: "", title: "" };

/** Hosts whose Icecast `status-json.xsl` names the playing track. */
const STATUS_ENDPOINTS: Readonly<Record<string, string>> = {
  "stream.nightride.fm": "https://stream.nightride.fm/status-json.xsl",
  "media01.gamingnow.net": "https://media01.gamingnow.net:8010/status-json.xsl",
};

/** The Icecast status endpoint for a station's stream, or null when it has none. */
export function statusEndpoint(station: Station): string | null {
  try {
    return STATUS_ENDPOINTS[new URL(station.url).hostname] ?? null;
  } catch {
    return null;
  }
}

interface IcecastSource {
  readonly listenurl?: unknown;
}

/**
 * The track now playing on `station`, from the Icecast source whose
 * `listenurl` ends in the stream's path. Null when the station has no status
 * endpoint; rejects when the request fails (callers ignore that: metadata never
 * affects playback).
 */
export async function fetchTrack(
  station: Station,
  signal: AbortSignal,
  network: RadioNetwork,
): Promise<TrackCredit | null> {
  const endpoint = statusEndpoint(station);
  if (!endpoint) return null;
  const path = new URL(station.url).pathname;
  const data = (await fetchJson(endpoint, signal, network)) as {
    icestats?: { source?: IcecastSource | IcecastSource[] };
  } | null;
  const sources = data?.icestats?.source;
  const list = Array.isArray(sources) ? sources : sources ? [sources] : [];
  const source = list.find(
    (item) => typeof item.listenurl === "string" && item.listenurl.endsWith(path),
  );
  return trackCredit(source);
}
