import { ScrollView, StyleSheet, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { playHaptic } from "../../ui/haptics";
import { RADII, SPACE } from "../../ui/metrics";
import { useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { KEY_BAR, type KeyBarAction, type Modifier } from "./keys";

export interface TerminalKeyBarProps {
  readonly modifier: Modifier | null;
  readonly disabled: boolean;
  readonly onAction: (action: KeyBarAction) => void;
}

/**
 * The sticky key bar above the keyboard (T3's accessory bar with Noli's
 * keys): Esc, one-shot Ctrl and Alt, Tab, Interrupt, arrows, symbols,
 * Home/End/PgUp/PgDn and Paste. A pending modifier shows as selected until
 * the next key uses it. Every key is a button for VoiceOver and TalkBack.
 */
export function TerminalKeyBar({ modifier, disabled, onAction }: TerminalKeyBarProps) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.bar,
        { backgroundColor: colors.groupedSection, borderTopColor: colors.separator },
      ]}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.keys}
        testID="terminal.keybar"
      >
        {KEY_BAR.map((action) => {
          const label = action.kind === "text" ? action.text : action.label;
          const selected = action.kind === "modifier" && action.modifier === modifier;
          return (
            <Touchable
              key={action.accessibilityLabel}
              accessibilityRole="button"
              accessibilityLabel={action.accessibilityLabel}
              accessibilityState={{ disabled, selected }}
              disabled={disabled}
              onPress={() => {
                playHaptic("selection");
                onAction(action);
              }}
              testID={`terminal.key.${action.accessibilityLabel.toLowerCase().replace(/\s+/g, "-")}`}
            >
              <View
                style={[
                  styles.key,
                  {
                    backgroundColor: selected ? colors.accent : colors.card,
                    borderColor: colors.border,
                  },
                ]}
              >
                <AppText
                  variant="label"
                  weight="semibold"
                  tone={selected ? "onAccent" : "text"}
                  mono
                >
                  {label}
                </AppText>
              </View>
            </Touchable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  keys: {
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xs,
    gap: SPACE.xs,
    alignItems: "center",
  },
  key: {
    minWidth: 40,
    height: 36,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADII.input / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
});
