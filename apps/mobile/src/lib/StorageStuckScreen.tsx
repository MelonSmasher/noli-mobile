import { msg, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Alert, Pressable, StyleSheet, Text, useColorScheme } from "react-native";

import { canResetLocalData, resetLocalData } from "./bootStorage";
import type { LocalDataReset } from "./localDataReset";
import { StillScreen, stillColors } from "./StillScreen";
import { storageStuckFailures, subscribeStorageStuck } from "./storageStuck";
import { resetConfirmation, stuckScreenState } from "./stuckScreen";

/**
 * Shown when storage stays closed for this launch. It says so, and offers a way out when a
 * relaunch can't help (a key that will never load again): resetting the local data, confirmed,
 * with what goes and what stays said plainly. Mounted inside DeviceLanguage (index.ts).
 */
export function StorageStuckScreen() {
  const m = useMessages();
  const colors = stillColors(useColorScheme() === "dark");
  const [resetting, setResetting] = useState(false);
  // A reset's outcome holds until the gate fails again, say after "opening it again".
  const failures = useSyncExternalStore(subscribeStorageStuck, storageStuckFailures);
  const [reset, setReset] = useState<{ outcome: LocalDataReset; failures: number } | null>(null);
  const outcome = reset !== null && reset.failures === failures ? reset.outcome : null;

  const confirmReset = () => {
    const confirmation = resetConfirmation(m);
    Alert.alert(confirmation.title, confirmation.body, [
      { text: m(msg("Cancel")), style: "cancel" },
      {
        text: m(msg("Reset")),
        style: "destructive",
        onPress: () => {
          setResetting(true);
          void resetLocalData()
            .catch((cause: unknown): LocalDataReset => {
              // It resolves today; a rejection still ends "Resetting…" with the failed note.
              console.warn("[storage] the local data reset failed", cause);
              return "failed";
            })
            .then((result) => {
              setResetting(false);
              setReset({ outcome: result, failures: storageStuckFailures() });
            });
        },
      },
    ]);
  };

  const { offersReset, note } = stuckScreenState(outcome, canResetLocalData(), m);

  return (
    <StillScreen
      testID="storage-stuck"
      title={m(msg("Noli can’t open its data"))}
      body={m(
        msg(
          "Noli couldn’t finish preparing its storage, so it won’t open your saved data yet. Close Noli and open it again.",
        ),
      )}
    >
      {offersReset ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: resetting }}
          disabled={resetting}
          onPress={confirmReset}
          style={({ pressed }) => [styles.action, { opacity: pressed || resetting ? 0.5 : 1 }]}
          testID="storage-stuck-reset"
        >
          <Text style={[styles.actionText, { color: colors.action }]}>
            {resetting ? m(msg("Resetting…")) : m(msg("Reset local data"))}
          </Text>
        </Pressable>
      ) : null}
      {note === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.note, { color: colors.muted }]}
          testID="storage-stuck-note"
        >
          {note}
        </Text>
      )}
    </StillScreen>
  );
}

const styles = StyleSheet.create({
  action: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16 },
  actionText: { fontSize: 16, fontWeight: "600", textAlign: "center" },
  note: { fontSize: 15, lineHeight: 21, textAlign: "center", maxWidth: 420 },
});
