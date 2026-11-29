import {
  composerReferences,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";
import { useRef, useState } from "react";
import { Modal, ScrollView, StyleSheet, TextInput, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { RADII, SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { makeStyles, useTheme } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { CHIP_LABEL_KIND, type Chip } from "./chips";
import { ComposerButton } from "./controls";
import { ComposerIcon } from "./icons";
import type { ComposerPort } from "./port";
import { resultOf } from "./references";

export interface ContextChipsProps {
  readonly prose: string;
  readonly chips: readonly Chip[];
  readonly disabled: boolean;
  readonly onRemove: (chip: Chip) => void;
  /** A file link in the prose was tapped: offer a line-range excerpt. */
  readonly onOpenFile: (path: string) => void;
  readonly onOpenChip: (chip: Chip) => void;
}

/**
 * Context chips above the editor (desktop renders them inline): captured or
 * live references, then the workspace files the prose links to, which open
 * the ContextPicker to capture a line range.
 */
export function ContextChips({
  prose,
  chips,
  disabled,
  onRemove,
  onOpenFile,
  onOpenChip,
}: ContextChipsProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const files = [
    ...new Set(
      composerReferences(prose)
        .filter((reference) => reference.kind === "file")
        .map((reference) => reference.value),
    ),
  ];
  if (!chips.length && !files.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.row}
      accessibilityLabel="Context"
      testID="composer.chips"
    >
      {chips.map((chip, index) => (
        <View key={`${index}:${chip.source.length}`} style={styles.chip}>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={`${CHIP_LABEL_KIND[chip.reference.kind]} context: ${chip.reference.label}${chip.reference.mode === "live" ? ", live" : ""}`}
            accessibilityHint="Shows the captured text"
            onPress={() => onOpenChip(chip)}
            style={styles.chipBody}
          >
            <ComposerIcon
              name={chip.reference.kind === "thread" ? "thread" : "context"}
              color={colors.accentText}
              size={13}
            />
            <AppText variant="caption" tone="accent" numberOfLines={1} style={styles.label}>
              {chip.reference.label}
            </AppText>
          </Touchable>
          <ComposerButton
            icon="close"
            compact
            accessibilityLabel={`Remove ${chip.reference.label}`}
            disabled={disabled}
            onPress={() => onRemove(chip)}
          />
        </View>
      ))}
      {files.map((path) => (
        <Touchable
          key={path}
          accessibilityRole="button"
          accessibilityLabel={`File ${path}`}
          accessibilityHint="Choose lines of this file to include as context"
          onPress={() => onOpenFile(path)}
          style={[styles.chip, styles.chipBody, styles.file]}
        >
          <ComposerIcon name="file" color={colors.text2} size={13} />
          <AppText variant="caption" tone="text2" mono numberOfLines={1} style={styles.label}>
            {path.split("/").at(-1)}
          </AppText>
        </Touchable>
      ))}
    </ScrollView>
  );
}

/** Read-only view of a chip's captured text. */
export function ChipPreview({
  chip,
  onClose,
}: {
  readonly chip: Chip | null;
  readonly onClose: () => void;
}) {
  const styles = useStyles();
  return (
    <Modal
      visible={chip !== null}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
      transparent={false}
    >
      {chip ? (
        <View style={styles.sheet} testID="composer.chipPreview">
          <View style={styles.header}>
            <AppText variant="headline" weight="semibold" numberOfLines={2} style={styles.label}>
              {chip.reference.label}
            </AppText>
            <ComposerButton
              icon="close"
              accessibilityLabel="Close context preview"
              onPress={onClose}
            />
          </View>
          <AppText variant="caption" tone="muted">
            {CHIP_LABEL_KIND[chip.reference.kind]} ·{" "}
            {chip.reference.mode === "live" ? "Live: access is granted when you send" : "Captured"}
            {chip.reference.source.path ? ` · ${chip.reference.source.path}` : ""}
          </AppText>
          <ScrollView style={styles.excerpt}>
            <AppText variant="footnote" mono selectable>
              {chip.reference.text ||
                "Live reference; the agent reads it through the authorized resource tool."}
            </AppText>
          </ScrollView>
        </View>
      ) : null}
    </Modal>
  );
}

function lineValue(text: string): number | undefined {
  const trimmed = text.trim();
  return trimmed ? Number(trimmed) : undefined;
}

export interface ContextPickerProps {
  readonly port: ComposerPort;
  readonly path: string | null;
  readonly onClose: () => void;
  readonly onInsert: (reference: ContextReference) => void;
}

/** Desktop `ContextPicker.svelte`: a workspace file range captured as an excerpt (`workspace.context`). */
export function ContextPicker({ port, path, onClose, onInsert }: ContextPickerProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [reference, setReference] = useState<ContextReference | null>(null);
  const [excerpt, setExcerpt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  // The caller keys the picker by path, so each file starts fresh.
  const generation = useRef(0);

  const load = async () => {
    if (!path) return;
    const request = ++generation.current;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const lineStart = lineValue(first);
      const lineEnd = lineValue(last);
      for (const line of [lineStart, lineEnd])
        if (line !== undefined && (!Number.isSafeInteger(line) || line < 1))
          throw new Error("Line numbers must be positive integers.");
      if (lineStart !== undefined && lineEnd !== undefined && lineEnd < lineStart)
        throw new Error("Last line must not precede first line.");
      const result = resultOf(
        await port.call(port.machineId, {
          command: "workspace.context",
          thread_id: port.threadId,
          request: { kind: "file", path, line_start: lineStart, line_end: lineEnd },
        }),
        "workspace.context",
      ).result;
      if (request !== generation.current) return;
      setReference({
        version: 1,
        kind: "attachment",
        label: path.slice(0, 512),
        mode: "captured",
        capturedAt: Date.now(),
        text: result.text,
        source: {
          machineId: port.machineId,
          threadId: port.threadId,
          path: result.path ?? path,
          lineStart: result.line_start ?? undefined,
          lineEnd: result.line_end ?? undefined,
        },
      });
      setExcerpt(result.text);
      if (result.truncated)
        setNote(
          "The server bounded this result. Select a smaller file range to capture the omitted content.",
        );
    } catch (cause) {
      if (request === generation.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (request === generation.current) setBusy(false);
    }
  };

  const insert = () => {
    if (!reference || busy || !excerpt.trim()) return;
    try {
      onInsert({ ...reference, mode: "captured", capturedAt: Date.now(), text: excerpt });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <Modal
      visible={path !== null}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <ScrollView
        style={styles.sheetScroll}
        contentContainerStyle={styles.sheet}
        keyboardShouldPersistTaps="handled"
        testID="composer.contextPicker"
      >
        <View style={styles.header}>
          <AppText variant="headline" weight="semibold" mono numberOfLines={2} style={styles.label}>
            {path}
          </AppText>
          <ComposerButton icon="close" accessibilityLabel="Close file preview" onPress={onClose} />
        </View>
        <View style={styles.range}>
          {(
            [
              ["First line", first, setFirst],
              ["Last line", last, setLast],
            ] as const
          ).map(([label, value, set]) => (
            <View key={label} style={styles.field}>
              <AppText variant="caption" tone="muted">
                {label}
              </AppText>
              <TextInput
                value={value}
                onChangeText={set}
                keyboardType="number-pad"
                accessibilityLabel={label}
                style={[styles.input, { color: colors.text, borderColor: colors.border }]}
              />
            </View>
          ))}
        </View>
        <Button
          label={busy ? "Reading…" : "Load file range"}
          busy={busy}
          disabled={busy || !port.online}
          onPress={() => void load()}
        />
        {reference ? (
          <View style={styles.field}>
            <AppText variant="caption" tone="muted">
              Captured excerpt · edit to narrow
            </AppText>
            <TextInput
              value={excerpt}
              onChangeText={setExcerpt}
              multiline
              accessibilityLabel="Captured excerpt"
              style={[
                styles.input,
                styles.excerptInput,
                { color: colors.text, borderColor: colors.border },
              ]}
            />
          </View>
        ) : null}
        {note ? (
          <AppText variant="caption" tone="muted" accessibilityRole="text">
            {note}
          </AppText>
        ) : null}
        {error ? (
          <AppText variant="footnote" tone="bad" accessibilityRole="alert">
            {error}
          </AppText>
        ) : null}
        <AppText variant="caption" tone="muted">
          Only your selected excerpt is sent.
        </AppText>
        <Button
          label="Insert context"
          disabled={busy || !reference || !excerpt.trim()}
          onPress={insert}
        />
      </ScrollView>
    </Modal>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    row: { gap: SPACE.xs, paddingHorizontal: SPACE.sm, paddingTop: SPACE.xs },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      maxWidth: 240,
      minHeight: TOUCH_TARGET - 8,
      borderRadius: RADII.pill,
      backgroundColor: colors.accentSoft,
      paddingLeft: SPACE.sm,
    },
    file: { backgroundColor: colors.card, paddingRight: SPACE.sm },
    chipBody: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      minHeight: TOUCH_TARGET - 8,
      flexShrink: 1,
    },
    label: { flexShrink: 1 },
    sheetScroll: { flex: 1, backgroundColor: colors.screen },
    sheet: { flexGrow: 1, gap: SPACE.sm, padding: SPACE.md, backgroundColor: colors.screen },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: SPACE.sm,
    },
    excerpt: {
      flex: 1,
      borderRadius: RADII.input,
      backgroundColor: colors.codeBackground,
      padding: SPACE.sm,
    },
    range: { flexDirection: "row", gap: SPACE.sm },
    field: { flex: 1, gap: 4 },
    input: {
      minHeight: TOUCH_TARGET,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: RADII.input,
      paddingHorizontal: SPACE.sm,
      backgroundColor: colors.card,
    },
    excerptInput: { minHeight: 160, textAlignVertical: "top", fontFamily: undefined },
  }),
);
