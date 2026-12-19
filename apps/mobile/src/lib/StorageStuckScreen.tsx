import { msg } from "gt-react-native";
import { ScrollView, StyleSheet, Text, useColorScheme } from "react-native";

import { m } from "../i18n/messages";

/**
 * Shown when storage stays closed for this launch: nothing that reads storage has loaded, so this
 * screen uses plain React Native and the system's colours. It says what the alert said, and stays.
 */
export function StorageStuckScreen() {
  const dark = useColorScheme() === "dark";
  const colors = dark ? DARK : LIGHT;
  return (
    // Scrolls, so the whole message stays reachable at large text sizes.
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.screen}
      testID="storage-stuck"
    >
      <Text accessibilityRole="header" style={[styles.title, { color: colors.title }]}>
        {m(msg("Noli can’t open its data"))}
      </Text>
      <Text style={[styles.body, { color: colors.body }]}>
        {m(
          msg(
            "Noli couldn’t finish preparing its storage, so it won’t open your saved data yet. Close Noli and open it again.",
          ),
        )}
      </Text>
    </ScrollView>
  );
}

// The splash screen's canvas (app.config.ts), so nothing jumps when it fades.
const LIGHT = { background: "#f5f5f2", title: "#1c1c1e", body: "#5c5c60" };
const DARK = { background: "#1d2021", title: "#f2f2f4", body: "#a4a4aa" };

const styles = StyleSheet.create({
  screen: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  title: { fontSize: 20, fontWeight: "600", textAlign: "center" },
  body: { fontSize: 16, lineHeight: 22, textAlign: "center", maxWidth: 420 },
});
