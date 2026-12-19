/**
 * Native code that writes into the purged directory (an open Quick Look or image viewer, a save to
 * Photos, dictation) puts this file in its folder while it uses it, and deletes the folder after.
 */
export const HOLD_MARKER = ".noli-hold";

function holdsItself(directory: PurgeEntry): boolean {
  return directory.list().some((entry) => normalizePurgeUri(entry.uri).endsWith(`/${HOLD_MARKER}`));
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
): boolean {
  let emptied = true;
  for (const entry of directory.list()) {
    if (
      keep(normalizePurgeUri(entry.uri)) ||
      (options.honourHoldMarkers && entry.isDirectory && holdsItself(entry))
    ) {
      emptied = false;
      continue;
    }
    if (entry.isDirectory && !purgeDirectory(entry, keep, options)) {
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
