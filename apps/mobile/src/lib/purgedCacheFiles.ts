import { normalizePurgeUri as normalize } from "./purgeDirectory";

/**
 * The one directory for derived and temporary copies (section 9.3 of .noli-port/PORT-PLAN.md):
 * downloads, previews, rendered diagrams, upload staging. Excluded from backup, with iOS file
 * protection `complete`, and purged on launch and on going to the background (purgedCache.ts).
 */
export function purgedCacheDirectoryUri(): string {
  // Prepared each time: the system (or Android's "Clear cache") can delete it while the app runs.
  return directoryUri ?? noliStorage().preparePurgedCacheDirectory();
}
let directoryUri: string | undefined;

const noliStorage = () =>
  (
    require("../../modules/noli-storage") as typeof import("../../modules/noli-storage")
  ).noliStorage();

/**
 * iOS: gives a file moved or copied into the directory its file protection `complete`, which a move
 * does not take from the folder. Android has no per-file class.
 */
export function protectPurgedFile(uri: string): void {
  if (directoryUri === undefined) noliStorage().protectPurgedFile(uri);
  else protectedForTests?.(uri);
}

/**
 * Settles once a file can be created in the directory. Its protection `complete` blocks that on
 * iOS from about 10 s after the device locks, so work running in the background waits for the
 * unlock instead of failing.
 */
export function untilPurgedCacheWritable(signal: AbortSignal): Promise<void> {
  if (directoryUri !== undefined) return Promise.resolve();
  const { waitForProtectedData } = require("./protectedData") as typeof import("./protectedData");
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    void waitForProtectedData().then(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    });
  });
}

/** Tests only: where the purged cache directory is, and what sees each file protected. */
export function setPurgedCacheDirectoryForTests(
  uri: string | undefined,
  onProtect?: (uri: string) => void,
): void {
  directoryUri = uri;
  protectedForTests = onProtect;
}
let protectedForTests: ((uri: string) => void) | undefined;

/** Handed to another app: kept until the next launch, since that app may still be reading it. */
const handedOff = new Set<string>();
/** In use in this app (an open preview): kept while held. */
const held = new Map<string, number>();

export function keepUntilNextLaunch(uri: string): void {
  handedOff.add(normalize(uri));
}

/** Keeps `uri` (a file or folder) through purges until the returned release is called. */
export function holdWhileInUse(uri: string): () => void {
  const key = normalize(uri);
  held.set(key, (held.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (held.get(key) ?? 1) - 1;
    if (count > 0) held.set(key, count);
    else held.delete(key);
  };
}

/** Whether a purge must leave `uri` (normalized) in place. */
export function isKeptThroughPurge(uri: string): boolean {
  return handedOff.has(uri) || held.has(uri);
}
