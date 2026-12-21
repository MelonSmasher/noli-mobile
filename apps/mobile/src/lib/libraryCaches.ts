/**
 * Folders that libraries create in the system cache directory, outside the purged one (issue #81):
 * plaintext copies a kill can leave, or a cache an earlier build kept. A launch deletes them whole,
 * since nothing of an earlier process still uses them.
 */
export const LIBRARY_CACHE_FOLDERS: ReadonlyArray<{
  readonly name: string;
  readonly writer: string;
}> = [
  { name: "ImagePicker", writer: "expo-image-picker's camera and library copies" },
  { name: "DocumentPicker", writer: "expo-document-picker's copies" },
  { name: "Camera", writer: "expo-camera's photos (the composer's camera)" },
  { name: "ImageManipulator", writer: "expo-image-manipulator's output (captures, fitted images)" },
  { name: "Audio", writer: "expo-audio's recordings on Android" },
  { name: "ExpoAudio", writer: "expo-audio's recordings on iOS" },
  { name: "AudioStream", writer: "expo-audio's streamed recordings" },
  // React Native's former OkHttp disk cache, before NoliStoragePackage gave it none (Android).
  { name: "http-cache", writer: "React Native's former HTTP cache on Android" },
  // Left by builds before the fork kept images in memory only (apps/mobile/deps/enriched-markdown).
  {
    name: "enrm_image_cache",
    writer: "react-native-enriched-markdown's former image cache on Android",
  },
];

/** Deletes each listed folder under the cache directory; one that fails doesn't stop the rest. */
export function purgeLibraryCaches(
  folder: (name: string) => { readonly exists: boolean; delete(): void },
  warn: (message: string, cause: unknown) => void,
): void {
  for (const { name } of LIBRARY_CACHE_FOLDERS) {
    try {
      const directory = folder(name);
      if (directory.exists) directory.delete();
    } catch (cause) {
      warn(`[storage] could not purge the ${name} cache folder`, cause);
    }
  }
}

/** An entry of a directory, as a launch purge sees it. */
export interface PurgeCandidate {
  readonly name: string;
  /** Milliseconds since the epoch, if known; read only for an entry `matches` picks. */
  modified(): number | undefined;
  delete(): void;
}

/**
 * expo-paste-input's Android files in the cache root: `<millis>_<n>.png|jpg`, `<millis>_<nanos>.gif`.
 * Its patch now writes into the purged cache; these are left by earlier builds.
 */
export const ANDROID_PASTE_FILE = /^\d+_\d+\.(?:png|jpg|gif)$/;

/**
 * Deletes the entries `matches` picks that an earlier process wrote: older than `launchedAt`. One
 * with no known time is left. Used for iOS's tmp (the document picker's Inbox copies, and pasted
 * images: everything there) and for pasted images that earlier builds left in Android's cache root.
 */
export function purgeEarlierEntries(
  entries: ReadonlyArray<PurgeCandidate>,
  matches: (name: string) => boolean,
  launchedAt: number,
  warn: (message: string, cause: unknown) => void,
): void {
  for (const entry of entries) {
    if (!matches(entry.name)) continue;
    try {
      // An entry that vanished or can't be read is left; the rest go on. File times and
      // `launchedAt` are both wall-clock: this assumes the clock doesn't jump back in the moments
      // between `launchedAt` and the sweep, or a file this process wrote then would look earlier.
      // An earlier entry stamped ahead of the clock is only kept until a later launch.
      const modified = entry.modified();
      if (modified === undefined || modified >= launchedAt) continue;
      entry.delete();
    } catch (cause) {
      warn(`[storage] could not purge ${entry.name}`, cause);
    }
  }
}
