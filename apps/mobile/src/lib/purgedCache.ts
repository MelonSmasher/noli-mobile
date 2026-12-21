import { AppState, Platform } from "react-native";

import { noliStorage } from "../../modules/noli-storage";

import { appAtomRegistry } from "../state/atom-registry";
import { purgeDirectory, type PurgeEntry } from "./purgeDirectory";
import { isKeptThroughPurge, purgedCacheDirectoryUri } from "./purgedCacheFiles";
import { LAUNCHED_AT } from "./launchTime";
import { ANDROID_PASTE_FILE, purgeEarlierEntries, purgeLibraryCaches } from "./libraryCaches";
import { forgetSentImagesUnder } from "./sentImageHandoff";
import { purgeGenerationAtom } from "./purgeGeneration";
import { makePurgeSchedule } from "./purgeSchedule";

/**
 * Purges the directory, and expo-image's own disk cache, which this app never asks for. A launch
 * purges what native code still marks as in use too: nothing of an earlier process is. It also
 * deletes the libraries' own folders in the system cache, which a kill can leave (libraryCaches).
 */
export async function purgePurgedCache(when: "launch" | "background"): Promise<void> {
  try {
    const { Directory, File, Paths } = await import("expo-file-system");
    if (when === "launch") {
      // The libraries' copies (libraryCaches.ts); a failure here never stops the purge below.
      const warn = (message: string, cause: unknown) => console.warn(message, cause);
      try {
        const cache = Paths.cache;
        purgeLibraryCaches((name) => new Directory(cache, name), warn);
        // Pasted images (and, on iOS, the document picker's Inbox copies) outside those folders.
        const earlier = (
          directory: InstanceType<typeof Directory>,
          modified: (
            entry: InstanceType<typeof Directory> | InstanceType<typeof File>,
          ) => number | undefined,
        ) =>
          directory.exists
            ? directory.list().map((entry) => ({
                name: entry.name,
                modified: () => modified(entry),
                delete: () => entry.delete(),
              }))
            : [];
        if (Platform.OS === "ios") {
          // Library/Caches → the container → tmp. Nothing of the app keeps a file there across a launch.
          const tmp = new Directory(cache.parentDirectory.parentDirectory, "tmp");
          // Its folders too: `Directory.info()` would size each one first, just for its time.
          const storage = noliStorage();
          const modified = (entry: { readonly uri: string }) =>
            storage.modificationTime(entry.uri) ?? undefined;
          purgeEarlierEntries(earlier(tmp, modified), () => true, LAUNCHED_AT, warn);
        } else {
          // Only paste-named entries match there, which the old writer made as files; `info()`
          // reads a file's time without sizing anything.
          purgeEarlierEntries(
            earlier(cache, (entry) => entry.info().modificationTime),
            (name) => ANDROID_PASTE_FILE.test(name),
            LAUNCHED_AT,
            warn,
          );
        }
      } catch (cause) {
        warn("[storage] could not purge the libraries' copies", cause);
      }
    }
    // Asked of the file system: a listing can return a folder as a File, by its URL's form.
    const wrap = (uri: string): PurgeEntry => {
      const isDirectory = Paths.info(uri).isDirectory === true;
      return {
        uri,
        isDirectory,
        list: () => (isDirectory ? new Directory(uri).list().map((entry) => wrap(entry.uri)) : []),
        delete: () => (isDirectory ? new Directory(uri) : new File(uri)).delete(),
      };
    };
    const root = wrap(purgedCacheDirectoryUri());
    if (!root.isDirectory) return;
    purgeDirectory(root, isKeptThroughPurge, { honourHoldMarkers: when === "background" });
    forgetSentImagesUnder(root.uri);
  } finally {
    // oxlint-disable-next-line noli-mobile/expo-image-memory-cache -- Only clears its disk cache, and keeps this module free of the component library until a purge.
    const { Image } = await import("expo-image");
    await Image.clearDiskCache();
  }
}

/**
 * Purges now (a launch) and each time the app goes to the background; App starts it after the
 * gate. What a purge removed is written again only once the app is back in the foreground.
 */
export function installPurgedCache(): () => void {
  const schedule = makePurgeSchedule<"launch" | "background">({
    purge: (when) =>
      purgePurgedCache(when).catch((cause: unknown) =>
        console.warn("[storage] could not purge the cache directory", cause),
      ),
    isActive: () => AppState.currentState === "active",
    rewrite: () => appAtomRegistry.update(purgeGenerationAtom, (generation) => generation + 1),
  });
  void schedule.purge("launch");
  const subscription = AppState.addEventListener("change", (state) => {
    // Files a share sheet or an open preview uses are held, so the purge leaves them.
    if (state === "background") void schedule.purge("background");
    else if (state === "active") schedule.activated();
  });
  return () => subscription.remove();
}
