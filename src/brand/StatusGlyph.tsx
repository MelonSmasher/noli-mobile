import {
  STATUS_KINDS,
  STATUS_TEXT,
  type StatusKind,
} from "@melonsmasher/noli-presentation/timeline";
import { Pressable, StyleSheet, View } from "react-native";

import { useTheme, type MobileColors } from "../ui/theme";
import { BrailleSpinner } from "./Braille";
import { NoliIcon, type IconName } from "./NoliIcon";

/*
 * The one status indicator every row shows in its trailing slot, whatever
 * the operation: a tool, a job, a sub-agent, a forge write, a task attempt
 * (desktop StatusGlyph.svelte). Identity icons never carry status
 * badges; this glyph does, and only this glyph. Kinds, their fallback words
 * and every operation's kind come from presentation `timeline/status`.
 */

export { STATUS_KINDS, STATUS_TEXT, type StatusKind };

/** Desktop `StatusGlyph.svelte` tones: muted spinner, amber clock, green check, red ✕, grey slash, amber ?. */
const TONE: Readonly<Record<StatusKind, keyof MobileColors>> = {
  running: "muted",
  waiting: "warn",
  done: "ok",
  failed: "bad",
  stopped: "muted",
  unknown: "warn",
};

const ICON: Readonly<Record<Exclude<StatusKind, "running">, IconName>> = {
  waiting: "clock",
  done: "check",
  failed: "x",
  stopped: "slash",
  unknown: "question",
};

/** The trailing slot's box: every glyph is this wide, so rows line up. */
export const STATUS_GLYPH_SIZE = 16;

export interface StatusGlyphProps {
  readonly kind: StatusKind;
  /**
   * What screen readers say: the row's own tensed sentence when it has one
   * ("Merging MR !15", "Stopped reviewer"); the kind's plain words otherwise.
   */
  readonly label?: string;
  /** Square box in points; every kind, the spinner too, fills it. */
  readonly size?: number;
  /**
   * Makes the glyph the row's one action (desktop `onclick`): a pending forge
   * write's glyph shows its decision in the message dock.
   */
  readonly onPress?: () => void;
  readonly testID?: string;
}

/**
 * Running is the braille spinner (its first frame under reduced motion);
 * every other kind has its own shape as well as its own colour, so no state
 * depends on colour vision. The glyph is one accessible image (or button)
 * carrying its label.
 */
export function StatusGlyph({
  kind,
  label,
  size = STATUS_GLYPH_SIZE,
  onPress,
  testID,
}: StatusGlyphProps) {
  const { colors } = useTheme();
  const color = colors[TONE[kind]];
  const glyph =
    kind === "running" ? (
      <BrailleSpinner size={size} color={color} />
    ) : (
      <NoliIcon name={ICON[kind]} size={size} color={color} />
    );
  const spoken = label ?? STATUS_TEXT[kind];
  const box = [styles.box, { width: size, height: size }];
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      hitSlop={14}
      onPress={onPress}
      style={box}
      testID={testID}
    >
      {glyph}
    </Pressable>
  ) : (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={spoken}
      style={box}
      testID={testID}
    >
      {glyph}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center", flexShrink: 0 },
});
