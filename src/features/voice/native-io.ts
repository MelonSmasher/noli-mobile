import { File, Paths } from "expo-file-system";

import type { TextFile } from "../../appearance/store";
import { MAX_VOICE_SETTINGS_BYTES } from "./settings";

const NAME = "voice.json";

/** `voice.json` in documents (per device), replaced in one move like `radio.json`. */
export const voiceSettingsFile: TextFile = {
  read: () => {
    const file = new File(Paths.document, NAME);
    if (!file.exists) return null;
    if (file.size > MAX_VOICE_SETTINGS_BYTES) throw new Error(`${NAME} is ${file.size} bytes`);
    return file.textSync();
  },
  write: (text) => {
    const next = new File(Paths.document, `${NAME}.next`);
    next.writeSync(text);
    next.moveSync(new File(Paths.document, NAME), { overwrite: true });
  },
};
