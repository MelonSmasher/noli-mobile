import { runAtomCommand } from "@noli/client-runtime/state/runtime";
import Constants from "expo-constants";
import { fetch } from "expo/fetch";
import { AppState } from "react-native";

import { loadNoliRadio } from "../../../modules/noli-radio";
import { setAudioSessionHolder } from "../../lib/audioSession";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "../../lib/foundation-fast-refresh";
import { appAtomRegistry } from "../../state/atom-registry";
import { saveMobilePreferences } from "../../state/preferences";
import { ArtistCache } from "./artists";
import { RadioController } from "./controller";
import type { RadioNetwork } from "./core";
import type { RadioInstances } from "./instance";
import { SettingsStore, type TextFile } from "./settings";

/**
 * Station search, Icecast status and artist lookups. Requests go straight to the disclosed hosts
 * (never through Noli Mesh) without cookies or other credentials; nothing about threads or
 * machines is sent.
 */
export const radioNetwork: RadioNetwork = {
  fetch: (url, init) => fetch(url, init),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as number),
};

/** Artist links and MusicBrainz pacing live in memory only: the app writes no cache file. */
function memoryFile(): TextFile {
  let text: string | null = null;
  return {
    read: () => text,
    write: (next) => {
      text = next;
    },
  };
}

/** The `radio` mobile preference, saved through the preferences store. */
function preferenceFile(saved: string | null): TextFile {
  return {
    read: () => saved,
    write: (text) => {
      void runAtomCommand(appAtomRegistry, saveMobilePreferences, { radio: text });
    },
  };
}

declare const module: { readonly hot?: FoundationHotModule } | undefined;

let instance: RadioController | null = null;

// A hot reload replaces this module, and the next radio attaches to the same native player.
disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  instance?.dispose();
  setAudioSessionHolder(() => false);
});

const instanceListeners = new Set<() => void>();

/** The process's radio if it has been made, without making it. */
export function peekRadio(): RadioController | null {
  return instance;
}

/** Calls `listener` once the process's radio is made. */
export function subscribeRadioInstance(listener: () => void): () => void {
  instanceListeners.add(listener);
  return () => instanceListeners.delete(listener);
}

/**
 * The process's radio, made the first time it is asked for, from the saved `radio` preference.
 * Playback lives in the native engine, which is only loaded once the radio is enabled.
 */
export function getRadio(saved: string | null): RadioController {
  if (instance) return instance;
  instance = new RadioController({
    settings: new SettingsStore(preferenceFile(saved)),
    artists: new ArtistCache(memoryFile()),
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
  const radio = instance;
  setAudioSessionHolder(() => {
    const status = radio.getSnapshot().status;
    return status === "live" || status === "connecting";
  });
  for (const listener of Array.from(instanceListeners)) listener();
  return radio;
}

/** The process's radio, for Home's button and the boundaries. */
export const processRadio: RadioInstances<RadioController> = {
  get: getRadio,
  peek: peekRadio,
  subscribe: subscribeRadioInstance,
};
