import { StyleSheet, Switch, TextInput, View, type TextInputProps } from "react-native";

import { AppText } from "../../ui/AppText";
import { ListRowLayout } from "../../ui/ListRow";
import { CONTINUOUS_CORNERS, RADII, SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { MONO, TYPE_SCALE } from "../../ui/typography";

export interface FormFieldProps extends Pick<
  TextInputProps,
  | "value"
  | "onChangeText"
  | "placeholder"
  | "multiline"
  | "autoFocus"
  | "onSubmitEditing"
  | "editable"
> {
  readonly label: string;
  /** Paths, URLs and refs: monospaced, no autocapitalise or autocorrect. */
  readonly mono?: boolean;
  readonly testID?: string;
}

/** A labelled text field on the grouped-section fill (SearchField's surface). */
export function FormField({
  label,
  mono = false,
  testID,
  editable = true,
  ...input
}: FormFieldProps) {
  const { appearance, colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.wrap}>
      <AppText variant="footnote" tone="muted" weight="medium" style={styles.label}>
        {label}
      </AppText>
      <TextInput
        {...input}
        editable={editable}
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        keyboardAppearance={appearance}
        autoCapitalize={mono ? "none" : "sentences"}
        autoCorrect={!mono}
        spellCheck={!mono}
        maxFontSizeMultiplier={TYPE_SCALE.body.maxScale}
        style={[styles.input, mono && styles.mono, !editable && styles.readOnly]}
        testID={testID}
      />
    </View>
  );
}

export interface ToggleRowProps {
  readonly label: string;
  readonly description?: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly disabled?: boolean;
  readonly testID?: string;
}

/** A list row with a native switch, themed to the accent. */
export function ToggleRow({
  label,
  description,
  value,
  onChange,
  disabled,
  testID,
}: ToggleRowProps) {
  const { colors } = useTheme();
  return (
    <ListRowLayout
      label={label}
      description={description}
      disabled={disabled}
      accessory={
        <Switch
          value={value}
          onValueChange={onChange}
          disabled={disabled}
          accessibilityLabel={label}
          trackColor={{ false: colors.border, true: colors.accent }}
          thumbColor={colors.card}
          ios_backgroundColor={colors.border}
          testID={testID}
        />
      }
    />
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    wrap: { gap: SPACE.xs },
    label: { paddingHorizontal: SPACE.xs },
    input: {
      minHeight: TOUCH_TARGET,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.sm,
      borderRadius: RADII.input,
      backgroundColor: colors.groupedSection,
      color: colors.text,
      fontSize: TYPE_SCALE.body.fontSize,
      ...CONTINUOUS_CORNERS,
    },
    mono: { fontFamily: MONO.fontFamily },
    readOnly: { color: colors.muted },
  }),
);
