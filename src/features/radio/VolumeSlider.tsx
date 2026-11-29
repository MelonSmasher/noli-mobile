import { useState } from "react";
import { StyleSheet, View, type GestureResponderEvent } from "react-native";

import { RADII, TOUCH_TARGET } from "../../ui/metrics";
import { useTheme } from "../../ui/theme";

/** Volume step for the accessibility increment and decrement actions. */
export const VOLUME_STEP = 5;

export interface VolumeSliderProps {
  /** 0–100. */
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly accessibilityLabel: string;
  readonly testID?: string;
}

/**
 * A 0–100 slider: drag or tap along the track; screen readers adjust it in
 * steps of 5. It claims the touch so a surrounding scroll view does not.
 */
export function VolumeSlider({ value, onChange, accessibilityLabel, testID }: VolumeSliderProps) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const update = (event: GestureResponderEvent) => {
    if (width > 0) {
      onChange(Math.round(Math.max(0, Math.min(1, event.nativeEvent.locationX / width)) * 100));
    }
  };
  const fraction = Math.max(0, Math.min(100, value)) / 100;
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{
        min: 0,
        max: 100,
        now: Math.round(value),
        text: `${Math.round(value)}%`,
      }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        const delta = event.nativeEvent.actionName === "increment" ? VOLUME_STEP : -VOLUME_STEP;
        onChange(Math.max(0, Math.min(100, Math.round(value) + delta)));
      }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={update}
      onResponderMove={update}
      style={styles.hit}
      testID={testID}
    >
      <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.border }]}>
        <View
          style={[styles.fill, { width: `${fraction * 100}%`, backgroundColor: colors.accent }]}
        />
      </View>
      <View
        pointerEvents="none"
        style={[
          styles.thumb,
          {
            left: fraction * Math.max(0, width - THUMB),
            backgroundColor: colors.onAccent,
            borderColor: colors.accent,
          },
        ]}
      />
    </View>
  );
}

const THUMB = 22;

const styles = StyleSheet.create({
  hit: { height: TOUCH_TARGET, justifyContent: "center", flex: 1 },
  track: { height: 4, borderRadius: RADII.pill, overflow: "hidden" },
  fill: { height: 4 },
  thumb: {
    position: "absolute",
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    borderWidth: 2,
  },
});
