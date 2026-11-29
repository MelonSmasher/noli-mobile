import { useIsFocused, useNavigation } from "@react-navigation/native";
import { StyleSheet } from "react-native";

import { useRouteVisible } from "../../navigation/useRouteVisible";
import { AppText } from "../../ui/AppText";
import { Icon } from "../../ui/Icon";
import { TOUCH_TARGET } from "../../ui/metrics";
import { useReducedMotion } from "../../ui/motion";
import { useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { BrailleTrace } from "./BrailleTrace";
import { useRadio, useTrace, type TraceFrame } from "./hooks";
import { freshnessLabel } from "./trace";
import { MINI_TRACE } from "./waveform";

/**
 * Height of the trace's one braille row: 6 cells at 12 pt high are 40 pt
 * wide, inside the 44 pt (iOS) / 48 dp (Android) button.
 */
const TRACE_ROW_HEIGHT = 12;

/**
 * The live indicator in the glyph's place: the trace, or desktop's LATE / LIVE
 * while the tap is behind or can't follow the station. The label never
 * scales with the system text size, so it stays inside the button; screen
 * readers get the state from the button's value instead.
 */
function LiveTrace({ frame, color }: { readonly frame: TraceFrame; readonly color: string }) {
  if (frame.state.freshness === "stale" || frame.state.freshness === "unavailable") {
    return (
      <AppText
        variant="caption"
        mono
        weight="semibold"
        tone="accent"
        maxFontSizeMultiplier={1}
        numberOfLines={1}
        aria-hidden
      >
        {frame.state.freshness === "stale" ? "LATE" : "LIVE"}
      </AppText>
    );
  }
  return (
    <BrailleTrace
      layers={frame.layers}
      columns={MINI_TRACE.columns}
      rows={MINI_TRACE.rows}
      rowHeight={TRACE_ROW_HEIGHT}
      color={color}
      testID="home.radio.trace"
    />
  );
}

/**
 * Home's radio entry in the header's fixed buttons, as
 * desktop's rail button: shown while Settings → Radio is on, it
 * opens the player sheet. While the stream is live the small braille waveform
 * replaces the glyph, in accent, inside the same button width, so the header
 * never reflows; under reduced motion the glyph stays, in accent. The
 * waveform samples the tap only while Home is focused and on screen and the
 * app is in the foreground (useTrace adds live, foreground and motion).
 */
export function RadioHeaderButton() {
  const [snapshot] = useRadio();
  const navigation = useNavigation();
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  // Under a sheet (Settings, the player) Home stays visible but loses focus;
  // only the focused route samples.
  const visible = useRouteVisible();
  const focused = useIsFocused();
  const frame = useTrace("mini", visible && focused);
  if (!snapshot.settings.enabled) return null;
  const live = snapshot.status === "live";
  const waveform = live && !reducedMotion;
  // The visualizer's state, as the capsule's label gave it (desktop's tooltip).
  const detail = waveform ? freshnessLabel(frame.state) : "";
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={live ? "Radio, playing" : "Radio"}
      accessibilityHint="Opens the radio"
      accessibilityValue={detail ? { text: detail } : undefined}
      onPress={() => navigation.navigate("RadioPlayer")}
      style={styles.button}
      testID="home.radio"
    >
      {waveform ? (
        <LiveTrace frame={frame} color={colors.accent} />
      ) : (
        <Icon name="radio" color={live ? colors.accent : colors.text} size={20} />
      )}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
});
