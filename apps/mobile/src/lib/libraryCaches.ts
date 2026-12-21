/**
 * Folders that libraries create in the system cache directory, outside the purged one (issue #81).
 * Each holds plaintext copies the app deletes after use; a kill mid-use leaves them, so a launch
 * deletes these folders whole: nothing of an earlier process still uses them.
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
