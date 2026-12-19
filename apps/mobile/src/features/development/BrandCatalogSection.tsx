import { STATUS_GLYPHS, TOOL_GLYPHS } from "@noli/shared/brand/glyphs";
import { useState } from "react";
import { View } from "react-native";

import { BrailleGlyph, IdlePair } from "../../components/brand/BrailleGlyph";
import { BrailleMeter } from "../../components/brand/BrailleMeter";
import { BrailleSpinner } from "../../components/brand/BrailleSpinner";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";

const HELD = new Set(["approval", "input"]);
const HALO = new Set(["approval", "done", "woke"]);

/** Development only: every brand glyph, spinner and meter in one place, for checking the look. */
export function BrandCatalogSection() {
  const [width, setWidth] = useState(0);
  return (
    <View className="gap-4">
      <AppText className="text-lg font-noli-semibold">Glyphs and motion</AppText>
      <View className="flex-row flex-wrap gap-4">
        {Object.entries(STATUS_GLYPHS).map(([name, pattern]) => (
          <View key={name} className="items-center gap-1">
            <BrailleGlyph
              pattern={pattern}
              size={18}
              unlit
              held={HELD.has(name)}
              halo={HALO.has(name)}
              tintColorClassName={name === "snoozed" ? "accent-instrument-dim" : undefined}
            />
            <AppText className="font-chrome text-chrome-xs text-foreground-muted">{name}</AppText>
          </View>
        ))}
        <View className="items-center gap-1">
          <IdlePair size={18} />
          <AppText className="font-chrome text-chrome-xs text-foreground-muted">idle</AppText>
        </View>
      </View>
      <View className="flex-row flex-wrap items-center gap-4">
        {Object.entries(TOOL_GLYPHS).map(([name, pattern]) => (
          <View key={name} className="items-center gap-1">
            <BrailleGlyph pattern={pattern} size={18} tintColorClassName="accent-foreground" />
            <AppText className="font-chrome text-chrome-xs text-foreground-muted">{name}</AppText>
          </View>
        ))}
        <View className="items-center gap-1">
          <BrailleSpinner size={18} />
          <AppText className="font-chrome text-chrome-xs text-foreground-muted">work</AppText>
        </View>
        <View className="items-center gap-1">
          <BrailleSpinner size={18} running />
          <AppText className="font-chrome text-chrome-xs text-foreground-muted">running</AppText>
        </View>
        <View className="items-center gap-1">
          <AppActivityIndicator />
          <AppText className="font-chrome text-chrome-xs text-foreground-muted">loading</AppText>
        </View>
      </View>
      <View className="gap-2" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {width > 0
          ? [8, 25, 62, 100].map((percent) => (
              <BrailleMeter
                key={percent}
                width={width}
                height={12}
                percent={percent}
                markPercent={percent === 62 ? 48 : null}
              />
            ))
          : null}
      </View>
    </View>
  );
}
