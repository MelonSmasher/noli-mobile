import { sourceControlClients } from "@noli/client-runtime/source-control-clients";
import type { KnownComposerContextKind } from "@noli/contracts";

/**
 * The kinds the context sheet shows a body for. A known kind missing here, such as one a newer
 * Noli adds, gets the notice that this version of the app can't show it, never an empty sheet.
 */
const CONTEXT_SHEET_KINDS: ReadonlySet<string> = new Set<KnownComposerContextKind>([
  "image",
  "file",
  "terminal",
  "element",
  "preview-annotation",
  "review-comment",
  "mention",
  "skill",
  "thread",
  "environment",
  "response",
  "issue",
]);

export function contextSheetShowsKind(kind: string): boolean {
  return CONTEXT_SHEET_KINDS.has(kind);
}

/** The issue's link when it is a web address with a host; anything else gets no button. */
export function issueWebLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname
      ? url
      : null;
  } catch {
    return null;
  }
}

// Standalone trackers by kind, named as the desktop names them.
const STANDALONE_TRACKER_NAMES: Readonly<Partial<Record<string, string>>> = {
  linear: "Linear",
  jira: "Jira",
};

/** A git host's tracker takes the host's own name; any other tracker, its kind. */
export function issueTrackerName(tracker: string): string {
  return sourceControlClients.find(tracker)?.label ?? STANDALONE_TRACKER_NAMES[tracker] ?? tracker;
}
