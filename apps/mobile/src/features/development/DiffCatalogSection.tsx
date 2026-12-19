import { useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { resolveNativeReviewDiffView } from "../diffs/nativeReviewDiffSurface";
import {
  buildNativeReviewDiffData,
  NATIVE_REVIEW_DIFF_CONTENT_WIDTH,
} from "../review/nativeReviewDiffAdapter";
import { buildReviewParsedDiff } from "../review/reviewModel";
import { useNativeReviewDiffBridge } from "../review/useNativeReviewDiffBridge";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

// Synthetic content only: no real paths, repositories or code.
const SAMPLE_PATCH = `diff --git a/src/example/greeting.ts b/src/example/greeting.ts
--- a/src/example/greeting.ts
+++ b/src/example/greeting.ts
@@ -1,5 +1,6 @@
 export function greet(name: string): string {
-  return "Hello, " + name;
+  const trimmed = name.trim();
+  return \`Hello, \${trimmed}\`;
 }
 
 export const DEFAULT_NAME = "world";
diff --git a/docs/example-notes.md b/docs/example-notes.md
--- a/docs/example-notes.md
+++ b/docs/example-notes.md
@@ -3,3 +3,4 @@
 ## Usage
 
 Call \`greet\` with a name.
+Leading and trailing spaces are trimmed.
diff --git a/docs/example-draft.md b/docs/example-guide.md
similarity index 100%
rename from docs/example-draft.md
rename to docs/example-guide.md
`;
const EMPTY_IDS: readonly string[] = [];

/**
 * The native review diff on synthetic content, for checking its look without a paired machine:
 * file headers (paths, counts, status) in the chrome face, code in the mono one and the rename
 * notice in prose.
 */
export function DiffCatalogSection() {
  const messages = useMessages();
  const { nativeReviewDiffStyle } = useAppearanceCodeSurface();
  const { themeAppearance } = useAppearancePreferences();
  const [data] = useState(() =>
    buildNativeReviewDiffData(buildReviewParsedDiff(SAMPLE_PATCH, "catalog:diff", messages)),
  );
  const bridge = useNativeReviewDiffBridge({
    threadKey: null,
    sectionId: "catalog:diff",
    diff: SAMPLE_PATCH,
    data,
    collapsedFileIds: EMPTY_IDS,
    viewedFileIds: EMPTY_IDS,
    selectedRowIds: EMPTY_IDS,
    canHighlight: true,
  });
  // The native view reports its content height; until then, and after a style change, estimate it.
  const [measured, setMeasured] = useState<{ styleJson: string; height: number } | null>(null);
  const [NativeDiff] = useState(() => resolveNativeReviewDiffView());
  return (
    <View className="gap-3">
      <Text className="text-lg font-noli-semibold text-foreground">Native review diff</Text>
      {NativeDiff ? (
        <View
          className="overflow-hidden rounded-md border border-border-subtle"
          style={{
            height:
              measured?.styleJson === bridge.styleJson
                ? measured.height
                : (data.rows.length + 2) * nativeReviewDiffStyle.rowHeight + 80,
          }}
        >
          <NativeDiff
            scrollEnabled={false}
            bounces={false}
            appearanceScheme={themeAppearance}
            rowHeight={nativeReviewDiffStyle.rowHeight}
            contentWidth={NATIVE_REVIEW_DIFF_CONTENT_WIDTH}
            style={{ flex: 1 }}
            rowsJson={bridge.rowsJson}
            themeJson={bridge.themeJson}
            styleJson={bridge.styleJson}
            tokensPatchJson={bridge.tokensPatchJson}
            tokensResetKey={bridge.tokensResetKey}
            onDebug={(event) => {
              bridge.onDebug(event);
              const { message, contentHeight } = event.nativeEvent;
              if (message === "metrics" && typeof contentHeight === "number") {
                setMeasured((current) =>
                  current?.styleJson === bridge.styleJson && current.height === contentHeight
                    ? current
                    : { styleJson: bridge.styleJson, height: contentHeight },
                );
              }
            }}
          />
        </View>
      ) : (
        <Text className="text-sm text-foreground-muted">The native diff isn't available here.</Text>
      )}
    </View>
  );
}
