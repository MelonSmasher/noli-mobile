import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../ui/AppText";
import { CONTINUOUS_CORNERS, RADII, SPACE } from "../../ui/metrics";
import { makeStyles } from "../../ui/theme";

export interface SheetProps {
  readonly visible: boolean;
  readonly title: string;
  /** Names the machine the action affects. */
  readonly subtitle?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly testID?: string;
}

/**
 * A bottom sheet over the current screen for short lifecycle choices
 * (snooze, rename). The backdrop and the system back gesture close it.
 */
export function Sheet({ visible, title, subtitle, onClose, children, testID }: SheetProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.fill}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={styles.backdrop}
          testID={testID ? `${testID}.backdrop` : undefined}
        />
        <View
          accessibilityViewIsModal
          style={[styles.sheet, { paddingBottom: insets.bottom + SPACE.md }]}
          testID={testID}
        >
          <View style={styles.header}>
            <AppText variant="headline" weight="bold" numberOfLines={2}>
              {title}
            </AppText>
            {subtitle ? (
              <AppText variant="footnote" tone="muted" numberOfLines={1}>
                {subtitle}
              </AppText>
            ) : null}
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    fill: { flex: 1, justifyContent: "flex-end" },
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: colors.shadow, opacity: 0.35 },
    sheet: {
      gap: SPACE.sm,
      paddingTop: SPACE.lg,
      paddingHorizontal: SPACE.md,
      borderTopLeftRadius: RADII.sheet,
      borderTopRightRadius: RADII.sheet,
      backgroundColor: colors.card,
      ...CONTINUOUS_CORNERS,
    },
    header: { gap: SPACE.xxs, paddingHorizontal: SPACE.xs },
  }),
);
