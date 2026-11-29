import { StyleSheet, View } from "react-native";

import { AppText } from "./AppText";
import { playHaptic } from "./haptics";
import { CONTINUOUS_CORNERS, RADII, SPACE, TOUCH_TARGET } from "./metrics";
import { makeStyles } from "./theme";
import { Touchable } from "./Touchable";

export interface Segment<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface SegmentedControlProps<T extends string> {
  readonly segments: readonly Segment<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly accessibilityLabel: string;
  readonly testID?: string;
}

/** A tonal segmented control: grouped-section track, card-coloured selected segment. */
export function SegmentedControl<T extends string>({
  segments,
  value,
  onChange,
  accessibilityLabel,
  testID,
}: SegmentedControlProps<T>) {
  const styles = useStyles();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      style={styles.track}
      testID={testID}
    >
      {segments.map((segment) => {
        const selected = segment.value === value;
        return (
          <Touchable
            key={segment.value}
            accessibilityRole="radio"
            accessibilityLabel={segment.label}
            accessibilityState={{ selected }}
            onPress={() => {
              if (selected) return;
              playHaptic("selection");
              onChange(segment.value);
            }}
            style={[styles.segment, selected && styles.selected]}
            testID={testID ? `${testID}.${segment.value}` : undefined}
          >
            <AppText
              variant="footnote"
              weight={selected ? "semibold" : "regular"}
              tone={selected ? "text" : "text2"}
              numberOfLines={1}
            >
              {segment.label}
            </AppText>
          </Touchable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    track: {
      flexDirection: "row",
      padding: SPACE.xxs,
      gap: SPACE.xxs,
      borderRadius: RADII.input,
      backgroundColor: colors.groupedSection,
      ...CONTINUOUS_CORNERS,
    },
    segment: {
      flex: 1,
      // Each segment is the pressable target, so it alone meets 44 pt / 48 dp;
      // the track's padding is not pressable.
      minHeight: TOUCH_TARGET,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: RADII.input - SPACE.xxs,
    },
    selected: { backgroundColor: colors.card },
  }),
);
