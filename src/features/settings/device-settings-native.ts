import { File, Paths } from "expo-file-system";

import type { TextFile } from "../../appearance/store";
import { setHapticsEnabled } from "../../ui/haptics";
import { DeviceSettingsStore } from "./device-settings";

/** A few bytes; anything larger is not this file. */
const MAX_BYTES = 4096;
const NAME = "device-settings.json";

/** `device-settings.json` in documents, replaced in one move like `appearance.json`. */
const file: TextFile = {
  read: () => {
    const saved = new File(Paths.document, NAME);
    if (!saved.exists || saved.size > MAX_BYTES) return null;
    return saved.textSync();
  },
  write: (text) => {
    const next = new File(Paths.document, `${NAME}.next`);
    next.writeSync(text);
    next.moveSync(new File(Paths.document, NAME), { overwrite: true });
  },
};

export const deviceSettings = new DeviceSettingsStore(file, (settings) =>
  setHapticsEnabled(settings.haptics),
);
