import { StyleSheet, Text, View } from "react-native";

import { useTheme } from "../ui/theme";
import { colorMix, fade, hsl } from "./paint";
import { NoliIcon } from "./NoliIcon";
import { MONO_FONT_FAMILY } from "../fonts";

/** Avatar hue: `(h·31 + charCode) >>> 0` over the name, mod 360 (desktop `SubagentAvatar`). */
export function avatarHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % 360;
}

/**
 * A sub-agent avatar (desktop `SubagentAvatar`): a tinted disc with the
 * agent's initial (brain for advisors, ghost without a name) in a hue derived
 * from its name. It is identity only: status never rides on it;
 * the row's trailing StatusGlyph carries it.
 */
export function SubagentAvatar({
  name,
  id,
  kind,
  size = 26,
  testID,
}: {
  readonly name: string;
  readonly id: string;
  readonly kind?: "main" | "sub" | "advisor" | "unknown";
  readonly size?: number;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const trimmed = name.trim();
  const hue = avatarHue(trimmed.toLowerCase() || id);
  const initial = trimmed.charAt(0).toUpperCase();
  const tint = colorMix(hsl(hue, 0.6, 0.58), 0.65, colors.text);
  const iconSize = Math.round(size * 0.58);
  let face;
  if (kind === "advisor") face = <NoliIcon name="brain" size={iconSize} color={tint} />;
  else if (initial) {
    face = (
      // Decorative: the agent's name is always written beside its avatar.
      <Text
        style={[styles.initial, { color: tint, fontSize: size * 0.46 }]}
        allowFontScaling={false}
        aria-hidden
        importantForAccessibility="no"
      >
        {initial}
      </Text>
    );
  } else face = <NoliIcon name="ghost" size={iconSize} color={tint} />;
  return (
    <View
      style={[
        styles.avatar,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: colorMix(hsl(hue, 0.55, 0.55), 0.18, colors.groupedSection),
          borderColor: fade(colors.border, 0.7),
        },
      ]}
      testID={testID}
    >
      {face}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  initial: { fontFamily: MONO_FONT_FAMILY, letterSpacing: -0.4 },
});
