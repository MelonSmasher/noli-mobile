import { SymbolView, type AndroidSymbol, type SFSymbol } from "expo-symbols";

import { TOUCH_TARGET } from "../../ui/metrics";
import { useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";

/** Transport and station symbols: SF Symbols on iOS, Material Symbols on Android. */
const RADIO_ICONS = {
  play: { ios: "play.fill", android: "play_arrow" },
  pause: { ios: "pause.fill", android: "pause" },
  next: { ios: "forward.end.fill", android: "skip_next" },
  stop: { ios: "stop.fill", android: "stop" },
  favorite: { ios: "star", android: "star" },
  favorited: { ios: "star.fill", android: "star" },
  mute: { ios: "speaker.slash.fill", android: "volume_off" },
  sound: { ios: "speaker.wave.2.fill", android: "volume_up" },
  link: { ios: "arrow.up.right.square", android: "open_in_new" },
  retry: { ios: "arrow.clockwise", android: "refresh" },
} as const satisfies Record<string, { ios: SFSymbol; android: AndroidSymbol }>;

export type RadioIconName = keyof typeof RADIO_ICONS;

export function RadioIcon({
  name,
  color,
  size = 20,
}: {
  readonly name: RadioIconName;
  readonly color: string;
  readonly size?: number;
}) {
  return <SymbolView name={RADIO_ICONS[name]} tintColor={color} size={size} type="monochrome" />;
}

export interface RadioButtonProps {
  readonly icon: RadioIconName;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly selected?: boolean;
  readonly size?: number;
  readonly tint?: string;
  readonly testID?: string;
}

/** An icon-only control with a full touch target. */
export function RadioButton({
  icon,
  accessibilityLabel,
  onPress,
  selected,
  size = 20,
  tint,
  testID,
}: RadioButtonProps) {
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={{
        width: TOUCH_TARGET,
        height: TOUCH_TARGET,
        alignItems: "center",
        justifyContent: "center",
      }}
      testID={testID}
    >
      <RadioIcon name={icon} color={tint ?? (selected ? colors.accent : colors.text)} size={size} />
    </Touchable>
  );
}
