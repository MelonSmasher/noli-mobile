import {
  DarkTheme,
  DefaultTheme,
  useNavigationContainerRef,
  type NavigationContainerRefWithCurrent,
  type ParamListBase,
} from "@react-navigation/native";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { AppKeyCommands } from "../modules/noli-composer-keys";
import { AppearanceProvider } from "./appearance/AppearanceProvider";
import { BrandClockProvider } from "./brand";
import { DataProvider } from "./data";
import { removeShareCopies } from "./features/conversation/share";
import { ProtectedStorageRecovery } from "./features/privacy/ProtectedStorageRecovery";
import { FirstRunGate } from "./features/onboarding";
import { ConnectionLogProvider } from "./features/settings/ConnectionLogProvider";
import { ShareQueueContext } from "./features/sharing/context";
import type { ShareQueue } from "./features/sharing/share-queue";
import { deviceSettings } from "./features/settings/device-settings-native";
import { followNavigation, TerminalLifecycle } from "./features/terminal/lifecycle";
import { Navigation } from "./navigation";
import { linkingFor } from "./navigation/linking";
import { runAppCommand } from "./navigation/shortcuts";
import type { NoliNavigationTheme } from "./navigation/options";
import { useReducedMotion } from "./ui/motion";
import { useTheme } from "./ui/theme";

export interface ThemedNavigationProps {
  /** Drives navigation from outside the tree (render tests). */
  readonly navigationRef?: NavigationContainerRefWithCurrent<ParamListBase>;
}

/** The navigator themed from the active palette and the reduced-motion setting. */
export function ThemedNavigation({ navigationRef }: ThemedNavigationProps) {
  const { appearance, colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const ownRef = useNavigationContainerRef<ParamListBase>();
  const ref = navigationRef ?? ownRef;
  const linking = useMemo(() => linkingFor(ref), [ref]);
  const theme = useMemo<NoliNavigationTheme>(() => {
    const base = appearance === "dark" ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark: appearance === "dark",
      colors: {
        primary: colors.accent,
        background: colors.screen,
        card: colors.screen,
        text: colors.text,
        border: colors.separator,
        notification: colors.bad,
      },
      reducedMotion,
    };
  }, [appearance, colors, reducedMotion]);
  // One shared animation clock for every brand motif; it stops under reduced motion.
  return (
    <BrandClockProvider reducedMotion={reducedMotion}>
      {/* The app's hardware-keyboard shortcuts. */}
      <AppKeyCommands enabled onCommand={(command) => runAppCommand(command, ref)}>
        <Navigation ref={ref} theme={theme} linking={linking} onStateChange={followNavigation} />
      </AppKeyCommands>
      <FirstRunGate navigationRef={ref} />
      <StatusBar style={appearance === "dark" ? "light" : "dark"} />
    </BrandClockProvider>
  );
}

export function App() {
  // Applies this phone's settings (haptics) before anything plays one.
  useState(deviceSettings.get);
  // A share copy a killed process left behind is a plaintext attachment;
  // it goes before anything else is shared.
  useEffect(() => {
    try {
      removeShareCopies();
    } catch (error) {
      console.warn("Leftover share copies were not removed", error);
    }
  }, []);
  // Shares from other apps are collected at launch and on
  // each return to the foreground; the share sheet collects again when a
  // share link opens it.
  // Loaded lazily like the store: expo-file-system's native module does not load under Jest.
  const [shares, setShares] = useState<ShareQueue | null>(null);
  useEffect(() => {
    let live = true;
    let subscription: { remove(): void } | null = null;
    import("./features/sharing/native-inbox").then(
      ({ shareQueue }) => {
        if (!live) return;
        setShares(shareQueue);
        void shareQueue.refresh();
        subscription = AppState.addEventListener("change", (state) => {
          if (state === "active") void shareQueue.refresh();
        });
      },
      (error: unknown) => console.warn("Sharing to Noli is unavailable", error),
    );
    return () => {
      live = false;
      subscription?.remove();
    };
  }, []);
  // KeyboardProvider feeds keyboard frames to every react-native-keyboard-controller
  // consumer: the composer's KeyboardStickyView and the feed's
  // KeyboardAwareLegendList. Without it both stay put and the keyboard covers
  // the composer.
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <AppearanceProvider>
          <DataProvider>
            <ProtectedStorageRecovery />
            <ConnectionLogProvider>
              <ShareQueueContext value={shares}>
                <ThemedNavigation />
              </ShareQueueContext>
            </ConnectionLogProvider>
            <TerminalLifecycle />
          </DataProvider>
        </AppearanceProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
