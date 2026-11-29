import { File, Paths, type Directory } from "expo-file-system";

import type { TextFile } from "../../appearance/store";
import { MAX_SETTINGS_BYTES } from "./settings";

/** A small JSON file written to a sibling and moved over the old one. */
function jsonFile(directory: Directory, name: string): TextFile {
  return {
    read: () => {
      const file = new File(directory, name);
      if (!file.exists) return null;
      if (file.size > MAX_SETTINGS_BYTES) throw new Error(`${name} is ${file.size} bytes`);
      return file.textSync();
    },
    write: (text) => {
      const next = new File(directory, `${name}.next`);
      next.writeSync(text);
      next.moveSync(new File(directory, name), { overwrite: true });
    },
  };
}

/** `radio.json` in documents: per-device settings, favourites, last station, volume. */
export const radioSettingsFile: TextFile = jsonFile(Paths.document, "radio.json");

/** Artist links and the MusicBrainz pacing time, in the cache directory. */
export const radioArtistFile: TextFile = jsonFile(Paths.cache, "radio-artists.json");
