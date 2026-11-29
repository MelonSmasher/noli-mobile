import { useNavigation } from "@react-navigation/native";
import { useCallback, useContext } from "react";
import { Linking, Platform } from "react-native";

import { AppDataContext, useDataStatus } from "../../data";
import { PrivacyView } from "./PrivacyView";

/**
 * Settings → Privacy, on the data layer's store status and clear-cache.
 * Without a running data layer the store reads as "opening", which keeps
 * Clear cache disabled.
 */
export function PrivacyScreen() {
  const navigation = useNavigation();
  const data = useContext(AppDataContext);
  const status = useDataStatus();
  const clearCache = useCallback(
    async (drafts: "keep" | "delete") => {
      if (!data) throw new Error("The data layer is not running.");
      return data.clearCache({ drafts });
    },
    [data],
  );
  return (
    <PrivacyView
      platform={Platform.OS === "android" ? "android" : "ios"}
      cache={{ state: status.state, discarded: status.discarded }}
      clearCache={clearCache}
      openMachines={() => navigation.navigate("Settings", { screen: "Machines" })}
      openSystemSettings={() => void Linking.openSettings()}
    />
  );
}
