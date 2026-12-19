import { AppState } from "react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { purgeDirectory, type PurgeEntry } from "./purgeDirectory";
import { isKeptThroughPurge, purgedCacheDirectoryUri } from "./purgedCacheFiles";
import { forgetSentImagesUnder } from "./sentImageHandoff";
import { purgeGenerationAtom } from "./purgeGeneration";

/**
 * Purges the directory, and expo-image's own disk cache, which this app never asks for. A launch
 * purges what native code still marks as in use too: nothing of an earlier process is.
 */
export async function purgePurgedCache(when: "launch" | "background"): Promise<void> {
  try {
    const { Directory, File, Paths } = await import("expo-file-system");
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
  const purge = (when: "launch" | "background") =>
    purgePurgedCache(when).catch((cause: unknown) =>
      console.warn("[storage] could not purge the cache directory", cause),
    );
  // What a purge removed is written again once it has finished and the app is in the foreground,
  // never in the background. Purges run one after another.
  let rewritePending = true;
  const rewriteWhenActive = () => {
    if (!rewritePending || AppState.currentState !== "active") return;
    rewritePending = false;
    appAtomRegistry.update(purgeGenerationAtom, (generation) => generation + 1);
  };
  let purging = purge("launch");
  void purging.then(rewriteWhenActive);
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      // Files a share sheet or an open preview uses are held, so the purge leaves them.
      rewritePending = true;
      purging = purging.then(() => purge("background"));
    } else if (state === "active") {
      void purging.then(rewriteWhenActive);
    }
  });
  return () => subscription.remove();
}
