import { RockerSwitch } from "./RockerSwitch";
import type { ThemedSwitchProps } from "./ThemedSwitch.types";

export type { ThemedSwitchProps } from "./ThemedSwitch.types";

/** The app's own switch on both platforms: Noli's rocker, not the platform's pill. */
export function ThemedSwitch(props: ThemedSwitchProps) {
  return <RockerSwitch {...props} />;
}
