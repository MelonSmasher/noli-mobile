import { Platform } from "react-native";

import type { AppSymbolName } from "../components/ui/AppSymbol";

/** The symbol for this device in a list row: an iPad on iPad, a phone everywhere else. */
export const THIS_DEVICE_SYMBOL: AppSymbolName =
  Platform.OS === "ios" && Platform.isPad ? { ios: "ipad", android: "smartphone" } : "iphone";
