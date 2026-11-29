import { forwardRef, useImperativeHandle, useRef, useState, type ComponentRef } from "react";
import { Platform, StyleSheet, TextInput, type TextInputSelectionChangeEvent } from "react-native";

import { ComposerKeyCommands, type KeyCommand } from "../../../modules/noli-composer-keys";
import { TYPE_SCALE } from "../../ui/typography";
import { makeStyles, useTheme } from "../../ui/theme";

export interface ComposerInputHandle {
  focus(): void;
  blur(): void;
  /** Places the caret (and the native selection) at `position`. */
  setCursor(position: number): void;
}

export interface ComposerInputProps {
  readonly value: string;
  /**
   * Advances when `value` was replaced from outside (the composer's
   * `textRevision`); otherwise `value` is the late echo of typing here and the
   * native text stays.
   */
  readonly revision: number;
  readonly placeholder: string;
  readonly accessibilityLabel: string;
  readonly editable: boolean;
  readonly onChangeText: (text: string) => void;
  readonly onCursor: (position: number) => void;
  /** Hardware-keyboard shortcuts; Return on a touch keyboard always inserts a newline. */
  readonly onKeyCommand: (command: KeyCommand) => void;
  /** False keeps hardware Return a newline (an editor prompt); chords still send. */
  readonly returnSubmits?: boolean;
  readonly onFocusChange?: (focused: boolean) => void;
  /** Ties the editor to the timeline's KeyboardGestureArea. */
  readonly nativeID?: string;
  readonly testID?: string;
}

/** Lines the input grows to before it scrolls (desktop caps the editor near this). */
export const MAX_INPUT_LINES = 8;

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    input: {
      color: colors.text,
      fontSize: TYPE_SCALE.body.fontSize,
      lineHeight: TYPE_SCALE.body.lineHeight,
      maxHeight: TYPE_SCALE.body.lineHeight * MAX_INPUT_LINES + 16,
      minHeight: TYPE_SCALE.body.lineHeight + 16,
      paddingHorizontal: 14,
      paddingTop: 10,
      paddingBottom: 6,
      textAlignVertical: "top",
    },
  }),
);

/**
 * The composer's editor: a plain multiline `TextInput` whose canonical text is
 * the draft's markdown source (chips are markdown links). Return inserts a
 * newline on touch keyboards; the wrapper turns hardware Enter into Send,
 * ⌘/Ctrl+Enter into the other delivery, never while an IME is composing.
 *
 * While typing, the native text is authoritative: each
 * keystroke is shown from local state in the same event, and `value`, which
 * reaches this prop a frame or more later, replaces it only with a newer
 * `revision` (an edit from outside), never as the echo of typing.
 */
export const ComposerInput = forwardRef<ComposerInputHandle, ComposerInputProps>(
  function ComposerInput(
    {
      value,
      revision,
      placeholder,
      accessibilityLabel,
      editable,
      onChangeText,
      onCursor,
      onKeyCommand,
      returnSubmits = true,
      onFocusChange,
      nativeID,
      testID,
    },
    ref,
  ) {
    const styles = useStyles();
    const { colors } = useTheme();
    const input = useRef<ComponentRef<typeof TextInput>>(null);
    const [shown, setShown] = useState({ text: value, revision });
    let current = shown;
    if (shown.revision !== revision) {
      current = { text: value, revision };
      setShown(current);
    }
    useImperativeHandle(
      ref,
      () => ({
        focus: () => input.current?.focus(),
        blur: () => input.current?.blur(),
        setCursor: (position) => input.current?.setSelection(position, position),
      }),
      [],
    );
    const selection = (event: TextInputSelectionChangeEvent) =>
      onCursor(event.nativeEvent.selection.end);
    return (
      <ComposerKeyCommands
        enabled={editable}
        returnSubmits={returnSubmits}
        onKeyCommand={onKeyCommand}
      >
        <TextInput
          ref={input}
          testID={testID}
          nativeID={nativeID}
          style={styles.input}
          value={current.text}
          multiline
          editable={editable}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          accessibilityLabel={accessibilityLabel}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          autoCorrect
          autoCapitalize="sentences"
          // Return is a newline (no submit on the touch keyboard).
          submitBehavior="newline"
          returnKeyType="default"
          textBreakStrategy={Platform.OS === "android" ? "simple" : undefined}
          onChangeText={(text) => {
            setShown((latest) => ({ ...latest, text }));
            onChangeText(text);
          }}
          onSelectionChange={selection}
          onFocus={() => onFocusChange?.(true)}
          onBlur={() => onFocusChange?.(false)}
        />
      </ComposerKeyCommands>
    );
  },
);
