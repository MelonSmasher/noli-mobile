import { RockerSwitch } from "./RockerSwitch";
import type { ThemedSwitchProps } from "./NativeSwitch.types";

export type { ThemedSwitchProps } from "./NativeSwitch.types";

/** The app's own switch on both platforms: Noli's rocker, not the platform's pill. */
export function ThemedSwitch(props: ThemedSwitchProps) {
  return <RockerSwitch {...props} />;
}
