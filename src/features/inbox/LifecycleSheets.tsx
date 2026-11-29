import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ListRow } from "../../ui/ListRow";
import { CONTINUOUS_CORNERS, RADII, SPACE, TOUCH_TARGET } from "../../ui/metrics";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { makeStyles, useTheme } from "../../ui/theme";
import { TYPE_SCALE } from "../../ui/typography";
import { customSnoozeUntil, snoozePresets, type SnoozeUnit } from "./model/snooze";
import { Sheet } from "./Sheet";
import type { LifecycleTarget } from "./useThreadActions";

export interface SnoozeSheetProps {
  /** The thread to snooze; null hides the sheet. */
  readonly target: LifecycleTarget | null;
  readonly onSnooze: (target: LifecycleTarget, untilMs: number) => void;
  readonly onClose: () => void;
}

const UNITS = [
  { value: "minutes", label: "Minutes" },
  { value: "hours", label: "Hours" },
  { value: "days", label: "Days" },
] as const;

/** Snooze presets (In 3 hours, Tomorrow 09:00, Next week) and a custom duration. */
export function SnoozeSheet({ target, onSnooze, onClose }: SnoozeSheetProps) {
  const styles = useStyles();
  const [custom, setCustom] = useState(false);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<SnoozeUnit>("hours");
  const close = () => {
    setCustom(false);
    setAmount("");
    onClose();
  };
  const presets = snoozePresets(new Date());
  const choose = (untilMs: number) => {
    if (!target) return;
    close();
    onSnooze(target, untilMs);
  };
  // Valid now means valid when confirmed; the time is taken on press.
  const customValid = customSnoozeUntil(amount, unit, 0) !== null;
  return (
    <Sheet
      visible={target !== null}
      title={`Snooze “${target?.thread.title || "Untitled"}”`}
      subtitle={
        target ? `On ${target.machineLabel}. Hidden until then; its work keeps running.` : undefined
      }
      onClose={close}
      testID="inbox.snooze"
    >
      <View style={styles.group}>
        {presets.map((preset) => (
          <ListRow
            key={preset.id}
            label={preset.label}
            onPress={() => choose(preset.untilMs)}
            testID={`inbox.snooze.${preset.id}`}
          />
        ))}
        <ListRow label="Custom…" onPress={() => setCustom(true)} testID="inbox.snooze.custom" />
      </View>
      {custom ? (
        <View style={styles.custom}>
          <SnoozeInput value={amount} onChangeText={setAmount} />
          <SegmentedControl
            accessibilityLabel="Unit"
            segments={UNITS}
            value={unit}
            onChange={setUnit}
          />
          <Button
            label="Snooze"
            disabled={!customValid}
            onPress={() => {
              const until = customSnoozeUntil(amount, unit, Date.now());
              if (until !== null) choose(until);
            }}
            testID="inbox.snooze.customConfirm"
          />
        </View>
      ) : null}
    </Sheet>
  );
}

function SnoozeInput({
  value,
  onChangeText,
}: {
  readonly value: string;
  readonly onChangeText: (text: string) => void;
}) {
  const styles = useStyles();
  const { colors, appearance } = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder="How long"
      placeholderTextColor={colors.muted}
      keyboardType="decimal-pad"
      keyboardAppearance={appearance}
      selectionColor={colors.accent}
      accessibilityLabel="Snooze duration"
      maxFontSizeMultiplier={TYPE_SCALE.body.maxScale}
      style={styles.input}
      testID="inbox.snooze.amount"
    />
  );
}

export interface RenameSheetProps {
  readonly target: LifecycleTarget | null;
  readonly onRename: (target: LifecycleTarget, title: string) => void;
  readonly onClose: () => void;
}

/** Rename: the server's row (or a refusal notice) follows; an unchanged title sends nothing. */
export function RenameSheet({ target, onRename, onClose }: RenameSheetProps) {
  const styles = useStyles();
  const { colors, appearance } = useTheme();
  // Null until edited: the field shows the thread's current title.
  const [edited, setEdited] = useState<string | null>(null);
  const title = edited ?? target?.thread.title ?? "";
  const trimmed = title.trim();
  const close = () => {
    setEdited(null);
    onClose();
  };
  const save = () => {
    if (!target || !trimmed) return;
    close();
    if (trimmed !== target.thread.title) onRename(target, trimmed);
  };
  return (
    <Sheet
      visible={target !== null}
      title="Rename thread"
      subtitle={target ? `On ${target.machineLabel}` : undefined}
      onClose={close}
      testID="inbox.rename"
    >
      <TextInput
        value={title}
        onChangeText={setEdited}
        autoFocus
        selectTextOnFocus
        placeholder="Title"
        placeholderTextColor={colors.muted}
        keyboardAppearance={appearance}
        selectionColor={colors.accent}
        returnKeyType="done"
        onSubmitEditing={save}
        accessibilityLabel="Thread title"
        maxFontSizeMultiplier={TYPE_SCALE.body.maxScale}
        style={styles.input}
        testID="inbox.rename.input"
      />
      {target && !target.online ? (
        <AppText variant="footnote" tone="warn">
          {target.machineLabel} is offline; renaming waits for it.
        </AppText>
      ) : null}
      <View style={styles.actions}>
        <Button label="Cancel" tone="neutral" onPress={close} />
        <Button
          label="Save"
          disabled={!trimmed || !target?.online}
          onPress={save}
          testID="inbox.rename.save"
        />
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    group: {
      borderRadius: RADII.groupedSection,
      backgroundColor: colors.groupedSection,
      overflow: "hidden",
      ...CONTINUOUS_CORNERS,
    },
    custom: { gap: SPACE.sm },
    input: {
      minHeight: TOUCH_TARGET,
      paddingHorizontal: SPACE.md,
      borderRadius: RADII.input,
      backgroundColor: colors.groupedSection,
      color: colors.text,
      fontSize: TYPE_SCALE.body.fontSize,
      ...CONTINUOUS_CORNERS,
    },
    actions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.sm },
  }),
);
