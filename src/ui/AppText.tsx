import { Text, type TextProps } from "react-native";

import { useTheme, type MobileColors } from "./theme";
import { FONT_WEIGHT, MONO, TYPE_SCALE, type TypeRoleName } from "./typography";

/** Text colours; each is contrast-enforced on every surface. */
export type TextTone =
  "text" | "text2" | "muted" | "accent" | "onAccent" | "ok" | "warn" | "bad" | "info" | "merged";

const TONE_ROLE: Record<TextTone, keyof MobileColors> = {
  text: "text",
  text2: "text2",
  muted: "muted",
  accent: "accentText",
  onAccent: "onAccent",
  ok: "okText",
  warn: "warnText",
  bad: "badText",
  info: "infoText",
  merged: "mergedText",
};

export interface AppTextProps extends TextProps {
  readonly variant?: TypeRoleName;
  readonly tone?: TextTone;
  readonly weight?: keyof typeof FONT_WEIGHT;
  /** JetBrains Mono for meta lines, paths and hashes. */
  readonly mono?: boolean;
}

/** All app text: a type-scale role, a contrast-safe tone and its Dynamic Type cap. */
export function AppText({
  variant = "body",
  tone = "text",
  weight = "regular",
  mono = false,
  style,
  ...props
}: AppTextProps) {
  const { colors } = useTheme();
  const role = TYPE_SCALE[variant];
  return (
    <Text
      maxFontSizeMultiplier={mono ? Math.min(role.maxScale, MONO.maxScale) : role.maxScale}
      {...props}
      style={[
        {
          color: colors[TONE_ROLE[tone]],
          fontSize: role.fontSize,
          lineHeight: role.lineHeight,
          fontWeight: FONT_WEIGHT[weight],
        },
        mono && { fontFamily: MONO.fontFamily, fontWeight: FONT_WEIGHT.regular },
        style,
      ]}
    />
  );
}
