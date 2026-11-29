import type { ComponentRef, Ref } from "react";
import { ActivityIndicator, StyleSheet, TextInput, View } from "react-native";

import { Icon } from "./Icon";
import { CONTINUOUS_CORNERS, RADII, SPACE, TOUCH_TARGET } from "./metrics";
import { makeStyles, useTheme } from "./theme";
import { TYPE_SCALE } from "./typography";

export interface SearchFieldProps {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly placeholder: string;
  readonly accessibilityLabel: string;
  /** Replaces the search glyph with a spinner while a search runs. */
  readonly busy?: boolean;
  /**
   * Draws the grouped-section fill (default). Off where the field sits on a
   * surface of its own, such as Home's glass bottom bar.
   */
  readonly filled?: boolean;
  /** The text input, for a caller that focuses it (Home's ⌘F / Ctrl+F). */
  readonly inputRef?: Ref<ComponentRef<typeof TextInput>>;
  /** Return in the field, which blurs it. */
  readonly onSubmitEditing?: () => void;
  /** The field lost the cursor. */
  readonly onBlur?: () => void;
  readonly testID?: string;
}

/** A search input on the grouped-section fill, themed keyboard and caret. */
export function SearchField({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  busy = false,
  filled = true,
  inputRef,
  onSubmitEditing,
  onBlur,
  testID,
}: SearchFieldProps) {
  const { appearance, colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={filled ? styles.filled : styles.plain}>
      {busy ? (
        <ActivityIndicator size="small" color={colors.muted} />
      ) : (
        <Icon name="search" color={colors.muted} size={16} />
      )}
      <TextInput
        ref={inputRef}
        onSubmitEditing={onSubmitEditing}
        onBlur={onBlur}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        keyboardAppearance={appearance}
        accessibilityLabel={accessibilityLabel}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        maxFontSizeMultiplier={TYPE_SCALE.body.maxScale}
        style={styles.input}
        testID={testID}
      />
    </View>
  );
}

const FIELD = {
  minHeight: TOUCH_TARGET,
  flexDirection: "row",
  alignItems: "center",
  gap: SPACE.xs,
  paddingHorizontal: SPACE.md,
  borderRadius: RADII.input,
  ...CONTINUOUS_CORNERS,
} as const;

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    filled: { ...FIELD, backgroundColor: colors.groupedSection },
    plain: FIELD,
    input: {
      flex: 1,
      minHeight: TOUCH_TARGET,
      color: colors.text,
      fontSize: TYPE_SCALE.body.fontSize,
    },
  }),
);
