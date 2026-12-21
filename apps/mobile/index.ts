// Must stay first: the render counter and behavior probe wrap the DevTools hook before any React commit.
import "./src/lib/launchTime";
import "./src/features/development/render-counter-entry";
import "./src/features/development/behavior-probe-entry";
// Before anything that can load GT and capture Hermes's Intl constructors.
import "./src/i18n/intl-polyfills";
import "./src/features/files/text-decoder-polyfill";
// Keeps the app's directories out of backups before anything writes to them.
import "./src/lib/storageBackstop";
// The storage gate: nothing that reads or writes storage loads before it passes (bootStorage.ts).
import { bootStorage } from "./src/lib/bootStorage";
import { whenStorageReady } from "./src/lib/storageGate";
import { isStorageStuck, subscribeStorageStuck } from "./src/lib/storageStuck";
import { StartFailedScreen } from "./src/lib/StartFailedScreen";
import { DeviceLanguage } from "./src/lib/StillScreen";
import { StorageStuckScreen } from "./src/lib/StorageStuckScreen";
import { registerRootComponent } from "expo";
import * as SplashScreen from "expo-splash-screen";
import {
  createElement,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";

// The splash stays up while the gate holds: a launch while the phone is locked waits there.
void SplashScreen.preventAutoHideAsync().catch(() => {});
void bootStorage();

let loadedApp: ComponentType | null = null;
let loadAppPromise: Promise<ComponentType> | null = null;

function loadApp(): ComponentType {
  if (loadedApp !== null) return loadedApp;
  require("react-native-gesture-handler");
  const { featureFlags } = require("react-native-screens") as typeof import("react-native-screens");
  // Enables iOS FormSheet sizing for nested native stacks in non-fitToContents sheets.
  featureFlags.experiment.synchronousScreenUpdatesEnabled = true;
  loadedApp = (require("./src/App") as typeof import("./src/App")).default;
  return loadedApp;
}

function startAppLoad(): Promise<ComponentType> {
  // Startup mounts the saved catalog and preferences, and App starts the outbox, uploads, drafts
  // and the share inbox as it loads, so both wait for the gate.
  loadAppPromise ??= whenStorageReady()
    .then(() => (require("./src/startup") as typeof import("./src/startup")).waitForEarlyStartup())
    .then(loadApp);
  return loadAppPromise;
}

// A failure is caught where it's shown (LaunchRoot); this one only starts the load.
void startAppLoad().catch(() => {});

function LaunchRoot() {
  const [App, setApp] = useState<ComponentType | null>(() => loadedApp);
  const [failed, setFailed] = useState(false);
  // Storage that stays closed never loads the app: say so on a still screen, over the splash.
  const stuck = useSyncExternalStore(subscribeStorageStuck, isStorageStuck);
  useEffect(() => {
    if ((stuck || failed) && App === null) void SplashScreen.hideAsync().catch(() => {});
  }, [stuck, failed, App]);
  useEffect(() => {
    if (App !== null) return;
    let active = true;
    startAppLoad().then(
      (resolved) => {
        if (active) setApp(() => resolved);
      },
      (cause: unknown) => {
        // Loading the app threw (startup or App): the splash would otherwise stay up, unexplained.
        console.error("[launch] the app could not load", cause);
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [App]);
  if (App !== null) return createElement(App);
  if (failed) return createElement(DeviceLanguage, null, createElement(StartFailedScreen));
  return stuck ? createElement(DeviceLanguage, null, createElement(StorageStuckScreen)) : null;
}

registerRootComponent(LaunchRoot);
