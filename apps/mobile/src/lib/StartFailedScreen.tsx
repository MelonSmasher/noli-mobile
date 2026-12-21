import { msg, useMessages } from "gt-react-native";

import { StillScreen } from "./StillScreen";

/** Shown when the app failed to load after storage opened. Mounted inside DeviceLanguage. */
export function StartFailedScreen() {
  const m = useMessages();
  return (
    <StillScreen
      testID="start-failed"
      title={m(msg("Noli couldn’t start"))}
      body={m(msg("Something went wrong while Noli was loading. Close Noli and open it again."))}
    />
  );
}
