import type { RadioNetwork } from "@melonsmasher/noli-presentation/radio";
import Constants from "expo-constants";
import { fetch } from "expo/fetch";
import { AppState } from "react-native";

import { loadNoliRadio } from "../../../modules/noli-radio";
import { ArtistCache } from "./artists";
import { RadioController } from "./controller";
import { radioArtistFile, radioSettingsFile } from "./native-io";
import { SettingsStore } from "./settings";
import { connectRadioAudio } from "../voice/voice";

/**
 * Station search, Icecast status and artist lookups. Requests go straight to
 * the disclosed hosts (never through Noli Mesh) without cookies or other
 * credentials; nothing about threads or machines is sent.
 */
export const radioNetwork: RadioNetwork = {
  fetch: (url, init) => fetch(url, init),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as number),
};

let instance: RadioController | null = null;

/**
 * The process's radio: settings in `radio.json` (documents, per device), artist
 * links in the cache directory, playback in the native engine, which is only
 * created once the radio is enabled.
 */
export function getRadio(): RadioController {
  if (instance) return instance;
  const radio = new RadioController({
    settings: new SettingsStore(radioSettingsFile),
    artists: new ArtistCache(radioArtistFile),
    network: radioNetwork,
    engine: loadNoliRadio,
    clock: {
      now: () => performance.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as number),
    },
    appActive: () => AppState.currentState === "active",
    development: Constants.expoConfig?.extra?.appVariant === "development",
  });
  // iOS dictation keeps the audio session active while the radio plays or connects.
  connectRadioAudio({
    holdsAudio: () => {
      const status = radio.getSnapshot().status;
      return status === "live" || status === "connecting";
    },
    subscribe: radio.subscribe,
  });
  instance = radio;
  return radio;
}
