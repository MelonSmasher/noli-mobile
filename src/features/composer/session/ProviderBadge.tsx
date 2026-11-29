import {
  CLAUDE_STAR_PATH,
  CLAUDE_STAR_VIEWBOX,
  type ProviderMarkName,
} from "@melonsmasher/noli-presentation/brand";
import { StyleSheet, View } from "react-native";
import { Path, Svg } from "react-native-svg";

import { ProviderMark } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { useTheme } from "../../../ui/theme";

/**
 * One mark per company for provider families and sign-in channels (desktop
 * `gateway/ProviderMark.svelte`): the Claude star for Anthropic, the
 * package's marks for the rest. Drawn in the theme's secondary text colour —
 * colours come only from the theme, so desktop's fixed brand
 * tints are not reproduced.
 */
const MARK: Record<string, ProviderMarkName | "claude"> = {
  anthropic: "claude",
  claude: "claude",
  open_ai: "openai",
  openai: "openai",
  codex: "openai",
  codex_device: "openai",
  gemini: "gemini",
  google: "gemini",
  google_gemini: "gemini",
  gemini_cli: "gemini",
  antigravity: "antigravity",
  xai: "grok",
  grok: "grok",
  kimi: "kimi",
  kimi_ai: "kimi",
  moonshot: "kimi",
  meta: "meta",
  devin: "devin",
  cursor: "cursor",
  opencode: "opencode",
  opencode_go: "opencode",
};

/** A provider's mark, or its initial in a circle when Noli has none. */
export function ProviderBadge({
  provider,
  size = 18,
}: {
  readonly provider: string;
  readonly size?: number;
}) {
  const { colors } = useTheme();
  const mark =
    MARK[
      provider
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    ];
  if (mark === "claude")
    return (
      <Svg width={size} height={size} viewBox={CLAUDE_STAR_VIEWBOX} accessibilityLabel={provider}>
        <Path d={CLAUDE_STAR_PATH} fill={colors.text2} />
      </Svg>
    );
  if (mark) return <ProviderMark name={mark} size={size} color={colors.text2} />;
  return (
    <View
      accessibilityLabel={provider}
      style={[
        styles.initial,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: colors.card,
          borderColor: colors.border,
        },
      ]}
    >
      <AppText
        variant="micro"
        tone="text2"
        style={{ fontSize: size * 0.55, lineHeight: size * 0.7 }}
      >
        {provider.trim().charAt(0).toUpperCase() || "?"}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  initial: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
