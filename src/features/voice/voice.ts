import { AppState } from "react-native";

import { loadNoliVoice } from "../../../modules/noli-voice";
import { playHaptic } from "../../ui/haptics";
import { DictationController, type RadioAudio } from "./dictation";
import { voiceSettingsFile } from "./native-io";
import { VoiceSettingsStore } from "./settings";

const NO_RADIO: RadioAudio = { holdsAudio: () => false, subscribe: () => () => undefined };
let radio: RadioAudio = NO_RADIO;

/**
 * The radio connects itself when it is created (`radio/radio.ts`), so voice
 * input never loads the radio; until then nothing holds the audio session.
 */
export function connectRadioAudio(audio: RadioAudio): void {
  radio = audio;
}

let instance: DictationController | null = null;

/**
 * The process's dictation. The native module loads on the first call that
 * needs it (the composer's effect or Settings → Voice), never at launch. A
 * trip to the background stops a recording (the native side does too); the
 * return re-reads the languages, since a language pack may have changed.
 */
export function getDictation(): DictationController {
  if (instance) return instance;
  const controller = new DictationController({
    native: loadNoliVoice,
    settings: new VoiceSettingsStore(voiceSettingsFile),
    clock: {
      now: () => performance.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as number),
    },
    radio: {
      holdsAudio: () => radio.holdsAudio(),
      subscribe: (listener) => radio.subscribe(listener),
    },
    haptic: playHaptic,
  });
  AppState.addEventListener("change", (state) => {
    if (state === "background") controller.background();
    else if (state === "active" && controller.getSnapshot().support)
      void controller.loadSupport(true);
  });
  instance = controller;
  return controller;
}
