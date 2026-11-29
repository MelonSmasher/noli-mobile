import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";

import type { PreferencesFile } from "./preferences";

/** The native modules the attachment pickers and image fitting use. */
export { Clipboard, DocumentPicker, File, ImageManipulator, ImagePicker, SaveFormat };

/*
 * The composer's native modules (files, pickers, image renderer, clipboard),
 * kept apart so tests of screens that mount the composer mock this one
 * module (like appearance/native-io and radio/native-io).
 */

const NAME = "composer-preferences.json";
const MAX_BYTES = 4096;

/** `composer-preferences.json` in the app documents, replaced in one move. */
export const nativePreferencesFile: PreferencesFile = {
  read() {
    const file = new File(Paths.document, NAME);
    if (!file.exists || file.size > MAX_BYTES) return null;
    return file.textSync();
  },
  write(text) {
    const next = new File(Paths.document, `${NAME}.next`);
    next.writeSync(text);
    next.moveSync(new File(Paths.document, NAME), { overwrite: true });
  },
};
