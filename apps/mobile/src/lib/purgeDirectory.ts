/** A file URL as the purge compares it: decoded, with no trailing slash. */
export const normalizePurgeUri = (uri: string) => decodeURI(uri).replace(/\/+$/, "");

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
export function purgeDirectory(directory: PurgeEntry, keep: (uri: string) => boolean): boolean {
  let emptied = true;
  for (const entry of directory.list()) {
    if (keep(normalizePurgeUri(entry.uri))) {
      emptied = false;
      continue;
    }
    if (entry.isDirectory && !purgeDirectory(entry, keep)) {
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
