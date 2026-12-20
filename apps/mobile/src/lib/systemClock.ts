import { requireNativeModule } from "expo";
import { useEffect, useState } from "react";
import { AppState, Platform } from "react-native";

function readSystem24HourClock(): boolean | undefined {
  if (Platform.OS !== "android") return undefined;
  return requireNativeModule<{ is24HourFormat(): boolean }>("NoliNativeControls").is24HourFormat();
}

/**
 * Android's 24-hour clock setting, re-read when the app returns to the foreground; undefined on
 * iOS, where the locale's hour cycle already follows the system's. Every clock time the app writes
 * (timestamps, the snooze picker, Day and night's readout) follows this one source.
 */
export function useSystem24HourClock(): boolean | undefined {
  const [is24Hour, setIs24Hour] = useState(readSystem24HourClock);
  // oxlint-disable-next-line noli/no-unreasoned-state-sync -- re-reads the native 24-hour setting when Android returns to the foreground
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setIs24Hour(readSystem24HourClock());
    });
    return () => subscription.remove();
  }, []);
  return is24Hour;
}
