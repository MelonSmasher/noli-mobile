import { GTProvider } from "gt-react-native";
import type { ReactNode } from "react";
import { ScrollView, StatusBar, StyleSheet, Text, useColorScheme, View } from "react-native";

import { deviceCatalogLocale } from "../i18n/gt";
import { stillStatusBarStyle } from "./stillStatusBar";

/**
 * A screen shown when the app can't load (storage stays closed, or loading failed). Nothing that
 * reads storage has loaded, so it uses plain React Native, the system's colours and the device's
 * language: the saved one lives in storage.
 */
export function StillScreen(props: {
  readonly testID: string;
  readonly title: string;
  readonly body: string;
  readonly children?: ReactNode;
}) {
  const dark = useColorScheme() === "dark";
  const colors = dark ? DARK : LIGHT;
  return (
    // Scrolls, so the whole message stays reachable at large text sizes.
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.screen}
      testID={props.testID}
    >
      <StatusBar barStyle={stillStatusBarStyle(dark)} />
      <Text accessibilityRole="header" style={[styles.title, { color: colors.title }]}>
        {props.title}
      </Text>
      <Text style={[styles.body, { color: colors.body }]}>{props.body}</Text>
      {props.children === undefined ? null : <View style={styles.actions}>{props.children}</View>}
    </ScrollView>
  );
}

/** Translates a still screen into the device's language. */
export function DeviceLanguage(props: { readonly children: ReactNode }) {
  return (
    <GTProvider locale={deviceCatalogLocale()} fallback={null}>
      {props.children}
    </GTProvider>
  );
}

export function stillColors(dark: boolean) {
  return dark ? DARK : LIGHT;
}

// The splash screen's canvas (app.config.ts), so nothing jumps when it fades.
const LIGHT = {
  background: "#f5f5f2",
  title: "#1c1c1e",
  body: "#5c5c60",
  action: "#b3261e",
  muted: "#5c5c60",
};
const DARK = {
  background: "#1d2021",
  title: "#f2f2f4",
  body: "#a4a4aa",
  action: "#ff8a80",
  muted: "#a4a4aa",
};

const styles = StyleSheet.create({
  screen: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  title: { fontSize: 20, fontWeight: "600", textAlign: "center" },
  body: { fontSize: 16, lineHeight: 22, textAlign: "center", maxWidth: 420 },
  actions: { marginTop: 12, alignItems: "center", gap: 8 },
});
