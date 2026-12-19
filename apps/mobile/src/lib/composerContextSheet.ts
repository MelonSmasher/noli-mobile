import { sourceControlClients } from "@noli/client-runtime/source-control-clients";
import type { KnownComposerContextKind } from "@noli/contracts";

/**
 * The kinds the context sheet has a body for. Every kind the contracts know must be listed, so a
 * Noli bump that adds one fails typecheck until someone decides how the sheet shows it; at runtime
 * any kind missing here gets the notice that this version of the app can't show it, never an empty
 * sheet.
 */
const CONTEXT_SHEET_KINDS = {
  image: true,
  file: true,
  terminal: true,
  element: true,
  "preview-annotation": true,
  "review-comment": true,
  mention: true,
  skill: true,
  thread: true,
  environment: true,
  response: true,
  issue: true,
} as const satisfies Record<KnownComposerContextKind, true>;

export function contextSheetShowsKind(kind: string): boolean {
  return Object.hasOwn(CONTEXT_SHEET_KINDS, kind);
}

/**
 * The issue's link, as parsed, when it is a web address with a host: its host (with any port that
 * isn't the default), and whether that host is another than the tracker's. Anything else gets no
 * button.
 */
export function issueWebLink(
  url: string,
  trackerHost: string,
): { readonly url: string; readonly host: string; readonly elsewhere: boolean } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname) {
    return null;
  }
  return { url: parsed.href, host: parsed.host, elsewhere: !sameHost(parsed, trackerHost) };
}

// The tracker's host read as the link's would be, so case and a default port don't count.
function sameHost(link: URL, trackerHost: string): boolean {
  try {
    return new URL(`${link.protocol}//${trackerHost}`).host === link.host;
  } catch {
    return false;
  }
}

// Standalone trackers by kind, named as the desktop names them.
const STANDALONE_TRACKER_NAMES: Readonly<Partial<Record<string, string>>> = {
  linear: "Linear",
  jira: "Jira",
};

/** A git host's tracker takes the host's own name; any other tracker, its kind. */
export function issueTrackerName(tracker: string): string {
  return (
    sourceControlClients.find(tracker)?.label ??
    (Object.hasOwn(STANDALONE_TRACKER_NAMES, tracker)
      ? STANDALONE_TRACKER_NAMES[tracker]
      : undefined) ??
    tracker
  );
}
