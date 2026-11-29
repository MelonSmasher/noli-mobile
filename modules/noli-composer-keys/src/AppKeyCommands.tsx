import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ReactNode } from "react";
import { type NativeSyntheticEvent, StyleSheet, View } from "react-native";

/**
 * The app's hardware-keyboard shortcuts, mapped from
 * desktop: ⌘N / Ctrl+N new thread, ⌘F search, ⌘, settings, ⌘[ back and
 * ⌘↓ jump to latest. The composer's Return chords and the terminal's keys
 * stay their own.
 */
export const APP_COMMANDS = ["newThread", "search", "settings", "back", "jumpToLatest"] as const;

export type AppCommand = (typeof APP_COMMANDS)[number];

export function isAppCommand(value: unknown): value is AppCommand {
  return APP_COMMANDS.some((command) => command === value);
}

interface NativeAppKeyCommandsProps {
  readonly shortcutsEnabled: boolean;
  readonly onAppCommand: (event: NativeSyntheticEvent<{ readonly command: string }>) => void;
  readonly style?: object;
  readonly children?: ReactNode;
}

const MODULE = "NoliComposerKeys";
const Native =
  requireOptionalNativeModule(MODULE) === null
    ? null
    : requireNativeView<NativeAppKeyCommandsProps>(MODULE, "AppKeyCommandsView");

/** Wraps the app; a plain `View` where the native module is absent (Jest). */
export function AppKeyCommands({
  enabled,
  onCommand,
  children,
}: {
  readonly enabled: boolean;
  readonly onCommand: (command: AppCommand) => void;
  readonly children: ReactNode;
}) {
  if (Native === null) return <View style={styles.fill}>{children}</View>;
  return (
    <Native
      style={styles.fill}
      shortcutsEnabled={enabled}
      onAppCommand={({ nativeEvent: { command } }) => {
        if (enabled && isAppCommand(command)) onCommand(command);
      }}
    >
      {children}
    </Native>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
