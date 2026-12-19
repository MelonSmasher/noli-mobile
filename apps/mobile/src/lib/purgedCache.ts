import { AppState } from "react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { purgeDirectory, type PurgeEntry } from "./purgeDirectory";
import { isKeptThroughPurge, purgedCacheDirectoryUri } from "./purgedCacheFiles";
import { purgeGenerationAtom } from "./purgeGeneration";

/**
 * Purges the directory, and expo-image's own disk cache, which this app never asks for. A launch
 * purges what native code still marks as in use too: nothing of an earlier process is.
 */
export async function purgePurgedCache(when: "launch" | "background"): Promise<void> {
  try {
    const { Directory } = await import("expo-file-system");
    const root = new Directory(purgedCacheDirectoryUri());
    if (!root.exists) return;
    const wrap = (
      entry: InstanceType<typeof Directory> | { uri: string; delete(): void },
    ): PurgeEntry => ({
      uri: entry.uri,
      isDirectory: entry instanceof Directory,
      list: () => (entry instanceof Directory ? entry.list().map(wrap) : []),
      delete: () => entry.delete(),
    });
    purgeDirectory(wrap(root), isKeptThroughPurge, { honourHoldMarkers: when === "background" });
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
  const rewrite = () => appAtomRegistry.update(purgeGenerationAtom, (generation) => generation + 1);
  // A preview written while the launch purge ran is written again.
  void purge("launch").then(rewrite);
  let purgedInBackground = false;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      // Files a share sheet or an open preview uses are held, so the purge leaves them.
      void purge("background");
      purgedInBackground = true;
    } else if (state === "active" && purgedInBackground) {
      purgedInBackground = false;
      rewrite();
    }
  });
  return () => subscription.remove();
}
