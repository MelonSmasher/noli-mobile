import type { ReactNode } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "./AppText";
import { IconButton } from "./IconButton";
import { SPACE } from "./metrics";
import { makeStyles } from "./theme";

export interface ScreenProps {
  readonly children: ReactNode;
  /** Centre a single empty state instead of scrolling a list. */
  readonly centred?: boolean;
  readonly testID?: string;
}

/**
 * A route's body: the screen surface, content inset under native headers
 * (including transparent Liquid Glass ones), 14 pt gutters, 21 pt between
 * sections.
 */
export function Screen({ children, centred = false, testID }: ScreenProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: insets.bottom + SPACE.lg },
        centred && styles.centred,
      ]}
      keyboardShouldPersistTaps="handled"
      testID={testID}
    >
      {children}
    </ScrollView>
  );
}

export interface SheetScreenProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly centred?: boolean;
  /**
   * How the route is presented (navigation/options): a sheet (`formSheet`)
   * or a full-screen modal (`FULL_SCREEN_MODAL`).
   */
  readonly presentation?: "sheet" | "fullScreen";
  readonly testID?: string;
}

/**
 * The status-bar inset a sheet's title row clears. An iOS form sheet starts
 * below the status bar; an iOS full-screen modal and every Android
 * presentation (cards and modals are edge-to-edge) start under it.
 */
export function sheetTopInset(
  platform: typeof Platform.OS,
  presentation: "sheet" | "fullScreen",
  safeAreaTop: number,
): number {
  return platform === "ios" && presentation === "sheet" ? 0 : safeAreaTop;
}

/**
 * A single-screen sheet's or full-screen modal's body. iOS presents sheets as
 * formSheets with detents and a grabber; Android as cards (navigation/options
 * `formSheet`). Both draw this title row with a close button, so the route is
 * dismissible without a gesture.
 */
export function SheetScreen({
  title,
  onClose,
  children,
  centred = false,
  presentation = "sheet",
  testID,
}: SheetScreenProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    // collapsable={false} is load-bearing on iOS form sheets (T3's
    // AddProjectScreen carries the same). Without it react-native-screens'
    // formSheet scroll-view correction (RNSScreen
    // applyFrameCorrectionForDescendantScrollView) reaches this ScrollView
    // and gives it the whole sheet's frame, so the first section ("Thread")
    // drew over the title ("Session"): on the iOS 27 simulator the content
    // began at y 385 under a title ending at y 427.
    <View
      collapsable={false}
      style={[
        styles.screen,
        { paddingTop: sheetTopInset(Platform.OS, presentation, insets.top) + SPACE.sm },
      ]}
      testID={testID}
    >
      <View style={styles.sheetHeader}>
        <AppText
          variant="headline"
          weight="heavy"
          accessibilityRole="header"
          style={styles.title}
          testID="sheet.title"
        >
          {title}
        </AppText>
        <IconButton
          icon="close"
          accessibilityLabel="Close"
          onPress={onClose}
          testID="sheet.close"
        />
      </View>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.lg },
          centred && styles.centred,
        ]}
        testID="sheet.content"
      >
        {children}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.screen },
    content: { gap: SPACE.lg, paddingHorizontal: SPACE.md, paddingTop: SPACE.md },
    centred: { flexGrow: 1, justifyContent: "center" },
    sheetHeader: {
      flexDirection: "row",
      alignItems: "center",
      paddingLeft: SPACE.md,
      paddingRight: SPACE.xxs,
    },
    title: { flex: 1 },
  }),
);
