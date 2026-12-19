import { AppState } from "react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { isForegroundHandoffActive } from "./foreground-handoff";
import { purgeDirectory, type PurgeEntry } from "./purgeDirectory";
import { isKeptThroughPurge, purgedCacheDirectoryUri } from "./purgedCacheFiles";
import { purgeGenerationAtom } from "./purgeGeneration";

/** Purges the directory, and expo-image's own disk cache, which this app never asks for. */
export async function purgePurgedCache(): Promise<void> {
  const { Directory } = await import("expo-file-system");
  const wrap = (
    entry: InstanceType<typeof Directory> | { uri: string; delete(): void },
  ): PurgeEntry => ({
    uri: entry.uri,
    isDirectory: entry instanceof Directory,
    list: () => (entry instanceof Directory ? entry.list().map(wrap) : []),
    delete: () => entry.delete(),
  });
  purgeDirectory(wrap(new Directory(purgedCacheDirectoryUri())), isKeptThroughPurge);
  appAtomRegistry.update(purgeGenerationAtom, (generation) => generation + 1);
  const { Image } = await import("expo-image");
  await Image.clearDiskCache();
}

/** Purges now (a launch) and each time the app goes to the background; App starts it after the gate. */
export function installPurgedCache(): () => void {
  const purge = () =>
    void purgePurgedCache().catch((cause: unknown) =>
      console.warn("[storage] could not purge the cache directory", cause),
    );
  purge();
  const subscription = AppState.addEventListener("change", (state) => {
    // Android reports a share sheet as the background; its file must stay.
    if (state === "background" && !isForegroundHandoffActive()) purge();
  });
  return () => subscription.remove();
}
