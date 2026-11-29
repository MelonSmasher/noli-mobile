import { useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { type CameraAccess, QrScannerView } from "../../../modules/noli-qr-scanner";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { CONTINUOUS_CORNERS, RADII, SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { makeStyles, useTheme } from "../../ui/theme";
import { TYPE_SCALE } from "../../ui/typography";
import type { MeshPort } from "./port";

export interface PairingCodeScannerProps {
  readonly visible: boolean;
  readonly port: MeshPort;
  /** The code's text, scanned or entered; the caller decodes it. Closes the scanner. */
  readonly onCode: (text: string) => void;
  readonly onClose: () => void;
}

/** What the sheet shows: asking, the camera, why there's no camera, or the text field. */
type Stage =
  | { readonly kind: "asking" }
  | { readonly kind: "camera" }
  | {
      readonly kind: "noCamera";
      readonly access: Exclude<CameraAccess, "granted">;
      readonly problem?: string;
    }
  | { readonly kind: "enter" };

export const VIEWFINDER_LABEL =
  "Camera viewfinder. Point it at the pairing code on the machine's screen; it is read automatically.";

const NO_CAMERA: Readonly<Record<Exclude<CameraAccess, "granted">, string>> = {
  denied:
    "Noli needs the camera to scan a pairing code. You can allow it next time, or enter the code instead.",
  blocked:
    "Camera access is off for Noli. Allow it in Settings to scan a pairing code, or enter the code instead.",
  unavailable: "This build of Noli can't scan. Enter the code instead.",
};

/**
 * Scans a machine's pairing code. Opening it is the user
 * tapping Scan, so that is when the camera permission is asked for, never
 * before. Anyone who can't use the camera enters the code's text instead
 * (`noli-server mesh hint` prints it). Either way the code only picks a
 * machine: pairing still needs Pair, the emoji comparison and approval.
 */
export function PairingCodeScanner({ visible, port, onCode, onClose }: PairingCodeScannerProps) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      {/* Mounted per opening, so each Scan starts over and asks for the camera then. */}
      {visible ? <ScannerBody port={port} onCode={onCode} onClose={onClose} /> : null}
    </Modal>
  );
}

function ScannerBody({ port, onCode, onClose }: Omit<PairingCodeScannerProps, "visible">) {
  const styles = useStyles();
  const { colors, appearance } = useTheme();
  const insets = useSafeAreaInsets();
  const [view, setView] = useState<Stage>({ kind: "asking" });
  const [text, setText] = useState("");

  useEffect(() => {
    let current = true;
    void port.requestCameraAccess().then(
      (access) => {
        if (!current) return;
        setView(access === "granted" ? { kind: "camera" } : { kind: "noCamera", access });
      },
      (error: unknown) => {
        if (!current) return;
        setView({
          kind: "noCamera",
          access: "unavailable",
          problem: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return () => {
      current = false;
    };
  }, [port]);

  const entered = text.trim();
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={[
        styles.fill,
        { paddingTop: insets.top + SPACE.md, paddingBottom: insets.bottom + SPACE.md },
      ]}
    >
      <View accessibilityViewIsModal style={styles.fill} testID="scanner">
        <View style={styles.header}>
          <AppText variant="headline" weight="bold" accessibilityRole="header">
            Scan a pairing code
          </AppText>
          <AppText variant="footnote" tone="muted">
            On the machine, open Noli → Settings → Noli Mesh and choose Pair a phone, or run
            noli-server mesh hint. The code only picks the machine: you still compare the emoji and
            approve there.
          </AppText>
        </View>
        {view.kind === "camera" ? (
          <QrScannerView
            active
            onCode={onCode}
            onCameraError={(message) =>
              setView({ kind: "noCamera", access: "unavailable", problem: message })
            }
            accessibilityLabel={VIEWFINDER_LABEL}
            style={styles.viewfinder}
            testID="scanner.viewfinder"
          />
        ) : null}
        {view.kind === "noCamera" ? (
          <View style={styles.body}>
            <Notice
              tone="warn"
              title={view.problem ? "The camera couldn't start" : "No camera for scanning"}
              detail={
                view.problem ? `${view.problem} Enter the code instead.` : NO_CAMERA[view.access]
              }
              testID="scanner.noCamera"
            />
            {view.access === "blocked" ? (
              <Button
                label="Open Settings"
                tone="neutral"
                onPress={() => void Linking.openSettings()}
                testID="scanner.settings"
              />
            ) : null}
          </View>
        ) : null}
        {view.kind === "enter" ? (
          <ScrollView
            style={styles.fill}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
          >
            <AppText variant="footnote" tone="muted">
              Paste the line noli-server mesh hint prints. It starts with {'{"noli_pairing_hint"'}.
            </AppText>
            <TextInput
              value={text}
              onChangeText={setText}
              autoFocus
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              placeholder='{"noli_pairing_hint":1,…}'
              placeholderTextColor={colors.muted}
              keyboardAppearance={appearance}
              selectionColor={colors.accent}
              accessibilityLabel="Pairing code text"
              maxFontSizeMultiplier={TYPE_SCALE.body.maxScale}
              style={styles.input}
              testID="scanner.text"
            />
            <Button
              label="Use this code"
              disabled={entered.length === 0}
              onPress={() => onCode(entered)}
              testID="scanner.useText"
            />
          </ScrollView>
        ) : null}
        <View style={styles.actions}>
          {view.kind !== "enter" ? (
            <Button
              label="Enter the code instead"
              tone="neutral"
              onPress={() => setView({ kind: "enter" })}
              testID="scanner.enter"
            />
          ) : null}
          <Button label="Cancel" tone="neutral" onPress={onClose} testID="scanner.cancel" />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    fill: { flex: 1, backgroundColor: colors.screen },
    header: { gap: SPACE.xs, paddingHorizontal: SPACE.md, paddingBottom: SPACE.md },
    viewfinder: {
      flex: 1,
      marginHorizontal: SPACE.md,
      borderRadius: RADII.sheet,
      overflow: "hidden",
      backgroundColor: colors.groupedSection,
      ...CONTINUOUS_CORNERS,
    },
    body: { gap: SPACE.md, paddingHorizontal: SPACE.md },
    input: {
      minHeight: TOUCH_TARGET * 3,
      padding: SPACE.md,
      borderRadius: RADII.input,
      backgroundColor: colors.groupedSection,
      color: colors.text,
      fontSize: TYPE_SCALE.body.fontSize,
      textAlignVertical: "top",
      ...CONTINUOUS_CORNERS,
    },
    actions: {
      flexDirection: "row",
      justifyContent: "flex-end",
      gap: SPACE.sm,
      paddingHorizontal: SPACE.md,
      paddingTop: SPACE.md,
    },
  }),
);
