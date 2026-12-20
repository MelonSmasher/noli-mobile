/**
 * The destinations the app adds beside Mesh Core's own (PORT-PLAN.md §9.2 and §10.2). The static
 * outbound gate (scripts/check-outbound.ts) checks the code names no others, and the dynamic
 * gate's allowlist (.noli-port/outbound-allowed.json) must list exactly these for their phases.
 */

// Radio's: contacted only after the user turns Radio on. Every https host its shipped code names
// is listed: streams, Icecast status, search and artist lookups; homepages and profiles open in
// the browser on a tap. A station found by search streams from the host the user picks.
export const RADIO_HOSTS: ReadonlyArray<string> = [
  "stream.nightride.fm",
  "nightride.fm",
  "stream.radioparadise.com",
  "radioparadise.com",
  "stream.surfernetwork.com",
  "www.weqx.com",
  "kexp.streamguys1.com",
  "www.kexp.org",
  "fluxfm.streamabc.net",
  "www.fluxfm.de",
  "media01.gamingnow.net",
  "gamingnow.net",
  "*.api.radio-browser.info",
  "itunes.apple.com",
  "music.apple.com",
  "musicbrainz.org",
  "open.spotify.com",
  "*.bandcamp.com",
  "github.com",
];

// Open VSX's: contacted only when the user searches or installs, never at launch. The API host
// answers file requests with a redirect to its content host; the app follows no other.
export const OPEN_VSX_HOSTS: ReadonlyArray<string> = ["open-vsx.org", "openvsx.eclipsecontent.org"];

/** Whether `host` is `allowed`, or below it when `allowed` is written `*.suffix`. */
export function hostMatches(allowed: string, host: string): boolean {
  return allowed.startsWith("*.") ? host.endsWith(allowed.slice(1)) : host === allowed;
}
