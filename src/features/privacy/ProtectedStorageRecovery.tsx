import { useEffect } from "react";
import { AppState } from "react-native";

import { useAppData, useDataStatus } from "../../data";
import { onProtectedDataAvailable } from "./unlock";

/**
 * Reopens a cache that was locked (the device not yet unlocked since it
 * started) or unavailable, when the device is unlocked or the app comes to
 * the foreground. Renders nothing; mounted once inside
 * `DataProvider`. A ready or failed store is left alone.
 */
export function ProtectedStorageRecovery() {
  const data = useAppData();
  const { state } = useDataStatus();
  useEffect(() => {
    if (state !== "locked" && state !== "unavailable") return;
    const retry = () => void data.retryOpen();
    const unlocked = onProtectedDataAvailable(retry);
    const foreground = AppState.addEventListener("change", (next) => {
      if (next === "active") retry();
    });
    return () => {
      unlocked.remove();
      foreground.remove();
    };
  }, [data, state]);
  return null;
}
