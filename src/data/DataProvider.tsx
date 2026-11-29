import { getRandomBytes } from "expo-crypto";
import { useEffect, useState, type ReactNode } from "react";

import { NoliClient, NoliNetwork, NoliRuntime } from "../../modules/noli-runtime";
import { appStateLifecycle } from "../storage/native/lifecycle";
import { AppData } from "./app-data";
import { AppDataContext } from "./hooks";

/**
 * Starts the app's data layer once per JavaScript runtime: opens the store,
 * follows the mesh status and the facade's machines, settles operations a
 * previous process left open, and flushes on background. Hooks below work
 * while it opens (they show empty or cached state).
 */
export function DataProvider({ children }: { readonly children: ReactNode }) {
  const [data] = useState(
    () =>
      new AppData({
        client: NoliClient,
        status: NoliRuntime,
        // Loaded on start, not with the module: render tests mount the app
        // without expo-sqlite and expo-file-system's native modules (the
        // store then reports `failed`).
        openStorage: async () => (await import("../storage/native/app-storage")).openAppStorage(),
        lifecycle: appStateLifecycle,
        network: NoliNetwork,
        randomBytes: getRandomBytes,
      }),
  );
  useEffect(() => {
    void data.start();
    return () => {
      void data.stop();
    };
  }, [data]);
  return <AppDataContext.Provider value={data}>{children}</AppDataContext.Provider>;
}
