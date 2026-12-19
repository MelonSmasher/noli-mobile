/**
 * Native code that writes into the purged directory (an open Quick Look or image viewer, a save to
 * Photos, dictation) puts this file in its folder while it uses it, and deletes the folder after.
 * It builds that folder under a name starting with this, which a background purge also leaves.
 */
export const HOLD_MARKER = ".noli-hold";

function holdsItself(directory: PurgeEntry): boolean {
  try {
    return directory
      .list()
      .some((entry) => normalizePurgeUri(entry.uri).endsWith(`/${HOLD_MARKER}`));
  } catch {
    // Native code may be deleting the folder as it finishes with it; leave it for the next purge.
    return true;
  }
}

/** A file URL as the purge compares it: decoded, with no trailing slash. */
export function normalizePurgeUri(uri: string): string {
  let decoded = uri;
  try {
    decoded = decodeURI(uri);
  } catch {
    // A name with a stray "%" is compared as it is.
  }
  return decoded.replace(/\/+$/, "");
}

export interface PurgeEntry {
  readonly uri: string;
  readonly isDirectory: boolean;
  readonly list: () => ReadonlyArray<PurgeEntry>;
  readonly delete: () => void;
}

/**
 * Deletes what is in `directory` except what `keep` names, and the folders around it. Returns
 * whether everything went. A file that will not go is skipped, never fatal.
 */
export function purgeDirectory(
  directory: PurgeEntry,
  keep: (uri: string) => boolean,
  options: { readonly honourHoldMarkers: boolean } = { honourHoldMarkers: true },
  depth = 0,
): boolean {
  let emptied = true;
  let entries: ReadonlyArray<PurgeEntry>;
  try {
    entries = directory.list();
  } catch {
    return false;
  }
  for (const entry of entries) {
    const uri = normalizePurgeUri(entry.uri);
    // Native code holds only folders directly in the directory; deeper names come from elsewhere.
    const held =
      options.honourHoldMarkers &&
      depth === 0 &&
      (uri.slice(uri.lastIndexOf("/") + 1).startsWith(HOLD_MARKER) ||
        (entry.isDirectory && holdsItself(entry)));
    if (keep(uri) || held) {
      emptied = false;
      continue;
    }
    if (entry.isDirectory && !purgeDirectory(entry, keep, options, depth + 1)) {
      emptied = false;
      continue;
    }
    try {
      entry.delete();
    } catch {
      emptied = false;
    }
  }
  return emptied;
}
