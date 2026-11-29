import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType, ReactNode } from "react";
import { type NativeSyntheticEvent, type StyleProp, View, type ViewStyle } from "react-native";

import { isKeyCommand, type KeyCommand } from "./commands";

/** The native wrapper's props (`ComposerKeyCommandsView.swift`, `ComposerKeyCommandsView.kt`). */
export interface NativeKeyCommandsProps {
  readonly keyCommandsEnabled: boolean;
  readonly returnSubmits: boolean;
  readonly onKeyCommand: (event: NativeSyntheticEvent<{ readonly command: string }>) => void;
  readonly style?: StyleProp<ViewStyle>;
  readonly children?: ReactNode;
}

export interface ComposerKeyCommandsProps {
  /** False turns no key into a command. */
  readonly enabled: boolean;
  /**
   * False leaves plain Return to the text input (a newline) while the ⌘Return
   * and ⇧⌘Return chords stay commands: the desktop's editor prompt. Default true.
   */
  readonly returnSubmits?: boolean;
  readonly onKeyCommand: (command: KeyCommand) => void;
  readonly children?: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
}

/**
 * The wrapper over a native view, or over a plain `View` where the native
 * module is absent (Jest, which has no hardware keyboard).
 */
export function createComposerKeyCommands(
  Native: ComponentType<NativeKeyCommandsProps> | null,
): ComponentType<ComposerKeyCommandsProps> {
  function ComposerKeyCommands({
    enabled,
    returnSubmits = true,
    onKeyCommand,
    children,
    style,
  }: ComposerKeyCommandsProps) {
    if (Native === null) return <View style={style}>{children}</View>;
    return (
      <Native
        style={style}
        keyCommandsEnabled={enabled}
        returnSubmits={returnSubmits}
        onKeyCommand={({ nativeEvent: { command } }) => {
          // A command sent just before `enabled` turned false is dropped.
          if (enabled && isKeyCommand(command)) onKeyCommand(command);
        }}
      >
        {children}
      </Native>
    );
  }
  return ComposerKeyCommands;
}

const MODULE = "NoliComposerKeys";

/**
 * Wraps the composer's TextInput and reports hardware-keyboard Return chords
 * (never the software keyboard's Return, never mid-composition).
 */
export const ComposerKeyCommands = createComposerKeyCommands(
  requireOptionalNativeModule(MODULE) === null
    ? null
    : requireNativeView<NativeKeyCommandsProps>(MODULE),
);
