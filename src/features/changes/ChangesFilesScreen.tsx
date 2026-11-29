import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { ThreadParams } from "../../screens/ThreadScreen";
import { AppText } from "../../ui/AppText";
import { Icon } from "../../ui/Icon";
import { ListRowLayout } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SearchField } from "../../ui/SearchField";
import { SheetScreen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { CODE_SURFACE, MONO } from "../../ui/typography";
import { useDiffEntries, useWorkspaceFeed, useWorkspaceView } from "./hooks";
import { loadedDigest } from "./list";
import { isViewed, KIND_GLYPH, KIND_LABEL } from "./model";

/**
 * Files (desktop ChangesView's file sidebar, T3 ReviewSheet's file list):
 * every changed file with its kind, counts and viewed mark, filtered by the
 * words typed. Choosing one closes the sheet and scrolls Changes to it.
 */
export function ChangesFilesScreen({ route }: StaticScreenProps<ThreadParams>) {
  const { machine, thread } = route.params;
  const navigation = useNavigation();
  const { colors } = useTheme();
  const feed = useWorkspaceFeed(machine, thread);
  const view = useWorkspaceView(feed);
  const diffs = useDiffEntries(feed);
  const [query, setQuery] = useState("");
  const files = view.workspace?.changes ?? [];
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = files.filter((file) =>
    words.every((word) => file.path.toLowerCase().includes(word)),
  );
  return (
    <SheetScreen title="Files" onClose={() => navigation.goBack()} testID="changesFiles.sheet">
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder="Search files"
        accessibilityLabel="Filter changed files"
        testID="changesFiles.search"
      />
      {shown.length ? (
        <ListSection
          title={
            words.length ? `${shown.length} of ${files.length} files` : `${files.length} files`
          }
        >
          {shown.map((file) => {
            const viewed = isViewed(
              view.viewed[file.path],
              file,
              loadedDigest(diffs.get(file.path)),
            );
            return (
              <Touchable
                key={file.path}
                accessibilityRole="button"
                accessibilityLabel={`${KIND_LABEL[file.kind]} ${file.path}${viewed ? ", viewed" : ""}`}
                onPress={() => {
                  feed.jump.set(file.path);
                  navigation.goBack();
                }}
                testID={`changesFiles.file.${file.path}`}
              >
                <ListRowLayout
                  leading={
                    <Text style={[styles.kind, { color: colors.muted }]}>
                      {KIND_GLYPH[file.kind]}
                    </Text>
                  }
                  label={file.path}
                  detail={`+${file.additions} −${file.deletions}`}
                  detailMono
                  accessory={
                    viewed ? (
                      <Icon name="viewed" color={colors.okText} size={16} />
                    ) : (
                      <View style={styles.spacer} />
                    )
                  }
                />
              </Touchable>
            );
          })}
        </ListSection>
      ) : (
        <AppText variant="footnote" tone="muted" testID="changesFiles.none">
          {files.length ? `No files match “${query.trim()}”.` : "No changed files."}
        </AppText>
      )}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  kind: {
    fontFamily: MONO.fontFamily,
    fontSize: CODE_SURFACE.fontSize,
    fontWeight: "700",
    width: 14,
  },
  spacer: { width: 16 },
});
