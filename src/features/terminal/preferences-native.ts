import { File, Paths } from "expo-file-system";

import type { TextFile } from "../../appearance/store";
import { PreferenceStore } from "./preferences";

/** A few bytes; anything larger is not a preferences file. */
const MAX_BYTES = 4096;

/** `terminal.json` in the document directory, replaced in one move like `appearance.json`. */
const preferencesFile: TextFile = {
  read: () => {
    const file = new File(Paths.document, "terminal.json");
    if (!file.exists || file.size > MAX_BYTES) return null;
    return file.textSync();
  },
  write: (text) => {
    const next = new File(Paths.document, "terminal.json.next");
    next.writeSync(text);
    next.moveSync(new File(Paths.document, "terminal.json"), { overwrite: true });
  },
};

export const terminalPreferences = new PreferenceStore(preferencesFile);
