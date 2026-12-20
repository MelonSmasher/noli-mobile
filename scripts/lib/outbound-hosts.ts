/**
 * The destinations the app adds beside Mesh Core's own (PORT-PLAN.md §9.2 and §10.2). The static
 * outbound gate (scripts/check-outbound.ts) checks the code names these and no others; the dynamic
 * gate's allowlist (.noli-port/outbound-allowed.json) may list only the ones the app contacts.
 */

// Radio's, contacted only after the user turns Radio on: its streams, Icecast status, station
// search and artist lookups. A station found by search streams from the host the user picks.
export const RADIO_CONTACTED_HOSTS: ReadonlyArray<string> = [
  "stream.nightride.fm",
  "stream.radioparadise.com",
  "stream.surfernetwork.com",
  "kexp.streamguys1.com",
  "fluxfm.streamabc.net",
  "media01.gamingnow.net",
  "*.api.radio-browser.info",
  "itunes.apple.com",
  "musicbrainz.org",
];

// Radio names these but never fetches them: homepages and artist profiles open in the browser on
// a tap, and github.com is only its User-Agent's contact address.
export const RADIO_LINKED_HOSTS: ReadonlyArray<string> = [
  "nightride.fm",
  "radioparadise.com",
  "www.weqx.com",
  "www.kexp.org",
  "www.fluxfm.de",
  "gamingnow.net",
  "music.apple.com",
  "open.spotify.com",
  "*.bandcamp.com",
  "github.com",
];

export const RADIO_HOSTS: ReadonlyArray<string> = [...RADIO_CONTACTED_HOSTS, ...RADIO_LINKED_HOSTS];

// Open VSX's: contacted only when the user searches or installs, never at launch. The API host
// answers file requests with a redirect to its content host; the app follows no other.
export const OPEN_VSX_HOSTS: ReadonlyArray<string> = ["open-vsx.org", "openvsx.eclipsecontent.org"];

/** Whether `host` is `allowed`, or below it when `allowed` is written `*.suffix`. */
export function hostMatches(allowed: string, host: string): boolean {
  return allowed.startsWith("*.") ? host.endsWith(allowed.slice(1)) : host === allowed;
}
