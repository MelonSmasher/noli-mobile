import type {
  LiveState,
  ModelCatalog,
  ThreadSettings,
  ThreadSummary,
} from "@melonsmasher/noli-contracts";
import { useState, type ReactNode } from "react";
import { Alert, Modal, ScrollView, StyleSheet, Switch, View } from "react-native";

import { EffortBrain } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { RADII, SPACE, TOUCH_TARGET } from "../../../ui/metrics";
import { SearchField } from "../../../ui/SearchField";
import { SegmentedControl } from "../../../ui/SegmentedControl";
import { makeStyles, useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { ComposerButton, ROW_FADE } from "../controls";
import { ComposerIcon, type ComposerIconName } from "../icons";
import { MODEL_SORTS, type ModelSort } from "../preferences";
import { ProviderBadge } from "./ProviderBadge";
import {
  AUTO_COMPACTION_DESCRIPTION,
  AUTO_EFFORT,
  AUTO_MODEL,
  approvalConfirmation,
  EXTENDED_CONTEXT_DESCRIPTION,
  isConcreteApprovalMode,
  modelNotes,
  modelOptions,
  modelPanes,
  prewalkChange,
  selectedModelValue,
  sessionView,
  workActive,
  type ContextPolicy,
  type ModelPane,
  type PickerKind,
  type PickerOption,
  type SessionChange,
  type SessionChangeKind,
  type SessionDisabled,
} from "./settings";
import type { ApprovalDefault } from "./useApprovalDefault";

const SORT_LABEL: Record<ModelSort, string> = {
  custom: "Custom",
  provider: "Provider",
  name: "Name",
  context: "Context",
};

export interface SessionControlsViewProps {
  readonly settings: ThreadSettings | null;
  readonly catalog: ModelCatalog | null;
  readonly policy: ContextPolicy | null;
  readonly approvalDefault: ApprovalDefault;
  readonly live: LiveState | null;
  /** `null` before a thread exists (new-thread draft). */
  readonly thread: ThreadSummary | null;
  readonly disabled: SessionDisabled;
  /** Auto Inference is a first-turn choice (`chatAutoModelAvailable`). */
  readonly autoModelAvailable: boolean;
  readonly pending?: ReadonlySet<SessionChangeKind>;
  readonly sort: ModelSort;
  readonly onSort: (sort: ModelSort) => void;
  readonly onChange: (change: SessionChange) => void;
}

function Pill({
  label,
  accessibilityLabel,
  leading,
  disabled,
  busy,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly leading: ReactNode;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onPress: () => void;
  readonly testID: string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      style={styles.pillTarget}
      testID={testID}
    >
      <View style={[styles.pill, disabled && styles.pillDisabled]}>
        {leading}
        <AppText
          variant="label"
          tone={disabled ? "muted" : "text2"}
          numberOfLines={1}
          style={styles.pillText}
        >
          {label}
        </AppText>
        <ComposerIcon name="chevronDown" color={colors.muted} size={10} />
      </View>
    </Touchable>
  );
}

function Sheet({
  title,
  visible,
  onClose,
  children,
  testID,
}: {
  readonly title: string;
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly testID: string;
}) {
  const styles = useStyles();
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={styles.sheet} testID={testID}>
        <View style={styles.sheetHeader}>
          <AppText variant="headline" weight="heavy" accessibilityRole="header" style={styles.flex}>
            {title}
          </AppText>
          <ComposerButton icon="close" accessibilityLabel={`Close ${title}`} onPress={onClose} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetBody}>
          {children}
        </ScrollView>
      </View>
    </Modal>
  );
}

function OptionRow({
  option,
  selected,
  leading,
  onPress,
  testID,
}: {
  readonly option: PickerOption;
  readonly selected: boolean;
  readonly leading?: ReactNode;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: option.disabled }}
      accessibilityLabel={`${option.label}${option.detail ? `, ${option.detail}` : ""}`}
      disabled={option.disabled}
      onPress={onPress}
      style={[styles.option, selected && { backgroundColor: colors.accentSoft }]}
      testID={testID}
    >
      {leading ? <View style={styles.optionLead}>{leading}</View> : null}
      <View style={styles.flex}>
        <AppText variant="footnote" weight="semibold" tone={option.disabled ? "muted" : "text"}>
          {option.label}
        </AppText>
        {option.detail ? (
          <AppText variant="caption" tone="muted">
            {option.detail}
          </AppText>
        ) : null}
      </View>
      {selected ? <ComposerIcon name="check" color={colors.accentText} size={16} /> : null}
    </Touchable>
  );
}

function SwitchRow({
  label,
  description,
  value,
  disabled,
  busy,
  onChange,
}: {
  readonly label: string;
  readonly description?: string;
  readonly value: boolean;
  readonly disabled: boolean;
  readonly busy?: boolean;
  readonly onChange: (value: boolean) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.switchRow}>
      <View style={styles.flex}>
        <AppText variant="footnote" weight="semibold">
          {label}
        </AppText>
        {description ? (
          <AppText variant="caption" tone="muted">
            {description}
          </AppText>
        ) : null}
      </View>
      <Switch
        value={value}
        disabled={disabled || busy}
        onValueChange={onChange}
        accessibilityLabel={label}
        accessibilityState={{ busy }}
        trackColor={{ true: colors.accent, false: colors.border }}
      />
    </View>
  );
}

/**
 * Desktop `SessionControls.svelte` for a phone: a horizontally scrolling row
 * of 44 pt pills (model, effort brain, approval, context, Prewalk), each
 * opening a sheet with desktop's options and states. Presentational: the
 * caller applies `onChange` (session.* commands for a thread, local settings
 * for a new-thread draft).
 */
export function SessionControlsView(props: SessionControlsViewProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const {
    settings,
    catalog,
    policy,
    live,
    thread,
    disabled,
    autoModelAvailable,
    sort,
    onSort,
    onChange,
  } = props;
  const pending = props.pending ?? new Set<SessionChangeKind>();
  const [open, setOpen] = useState<PickerKind | null>(null);
  const [pane, setPane] = useState<ModelPane>("roles");
  const [query, setQuery] = useState("");
  const view = sessionView({
    settings,
    catalog,
    policy,
    approvalDefault: props.approvalDefault,
    live,
    thread,
    autoModelAvailable,
    pending,
    sort,
  });
  const close = () => {
    setOpen(null);
    setQuery("");
  };
  const show = (kind: PickerKind) => {
    setQuery("");
    if (kind === "model") setPane("roles");
    setOpen(kind);
  };
  const listInput = {
    catalog,
    sort,
    pane,
    query,
    canManualModel: view.model.canManual,
    canAutoModel: view.model.canAuto,
    selectingAutoModel: view.model.selectingAuto,
  };
  const options = modelOptions(listInput);
  const notes = modelNotes(listInput, options);
  const selected = selectedModelValue(view.model, pane, query);
  const searching = query.trim() !== "";

  const chooseModel = (option: PickerOption) => {
    if (option.disabled || disabled.model) return;
    close();
    if (option.value !== view.model.savedModel) onChange({ kind: "model", model: option.value });
  };
  const chooseApproval = (value: string) => {
    if (!isConcreteApprovalMode(value) || value === view.approval.current) {
      close();
      return;
    }
    close();
    if (thread && workActive(thread, live)) {
      Alert.alert("Change approval mode?", approvalConfirmation(value), [
        { text: "Cancel", style: "cancel" },
        {
          text: "Change approval mode",
          onPress: () => onChange({ kind: "approval", approval: value }),
        },
      ]);
    } else {
      onChange({ kind: "approval", approval: value });
    }
  };

  const pills: { kind: PickerKind; label: string; a11y: string; leading: ReactNode }[] = [
    {
      kind: "model",
      label: view.model.display,
      a11y: `Model: ${view.model.display}`,
      leading: view.model.selectingAuto ? (
        <ComposerIcon name="brain" color={colors.accentText} size={15} />
      ) : (
        view.model.providers.map((provider) => (
          <ProviderBadge key={provider} provider={provider} size={16} />
        ))
      ),
    },
    {
      kind: "effort",
      label: view.effort.display,
      a11y: `Effort level: ${view.effort.display}`,
      leading: <EffortBrain level={view.effort.icon} compact />,
    },
    {
      kind: "approval",
      label: view.approval.display,
      a11y: `Approval mode: ${view.approval.display}`,
      leading: <ComposerIcon name="shield" color={colors.text2} size={14} />,
    },
    {
      kind: "context",
      label: view.context.autoCompaction ? "On" : "Off",
      a11y: `Context: auto-compaction ${view.context.autoCompaction ? "On" : "Off"}, extended context ${view.context.extendedContext ? "On" : "Off"}`,
      leading: (
        <View style={styles.inline}>
          <ComposerIcon name="wand" color={colors.text2} size={14} />
          {view.context.extendedContext ? (
            <ComposerIcon name="expand" color={colors.text2} size={12} />
          ) : null}
        </View>
      ),
    },
    {
      kind: "prewalk",
      label: view.prewalk.enabled ? "On" : "Off",
      a11y: `Prewalk settings: ${view.prewalk.enabled ? "On" : "Off"}`,
      leading: <ComposerIcon name={"walk" as ComposerIconName} color={colors.text2} size={14} />,
    },
  ];
  const pendingOf: Record<PickerKind, boolean> = {
    model: pending.has("model"),
    effort: pending.has("thinking"),
    approval: pending.has("approval"),
    context: pending.has("auto_compaction") || pending.has("extended_context"),
    prewalk: pending.has("prewalk"),
  };

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.row}
        accessibilityLabel="Session settings"
        testID="composer.session"
      >
        {pills.map((pill) => (
          <Pill
            key={pill.kind}
            label={pill.label}
            accessibilityLabel={pill.a11y}
            leading={pill.leading}
            disabled={disabled[pill.kind]}
            busy={pendingOf[pill.kind]}
            onPress={() => show(pill.kind)}
            testID={`composer.session.${pill.kind}`}
          />
        ))}
      </ScrollView>

      <Sheet
        title="Model"
        visible={open === "model"}
        onClose={close}
        testID="composer.session.modelSheet"
      >
        {view.model.canAuto || view.model.selectingAuto ? (
          <>
            <SwitchRow
              label="Auto Inference"
              description={
                view.model.selectingAuto
                  ? "Model and effort are selected on first send."
                  : "Use the default role or choose a model for this thread."
              }
              value={view.model.selectingAuto}
              disabled={
                disabled.model ||
                (view.model.selectingAuto ? !view.model.canManual : !view.model.canAuto)
              }
              onChange={(enabled) => {
                setPane("roles");
                setQuery("");
                onChange({ kind: "model", model: enabled ? AUTO_MODEL : "@default" });
              }}
            />
          </>
        ) : null}
        {!view.model.selectingAuto ? (
          <>
            <SearchField
              value={query}
              onChangeText={setQuery}
              placeholder="Search models"
              accessibilityLabel="Search models"
              busy={catalog?.refreshing ?? false}
            />
            {!searching ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.panes}
                keyboardShouldPersistTaps="handled"
              >
                {modelPanes(catalog).map((item) => (
                  <Touchable
                    key={item.pane}
                    accessibilityRole="button"
                    accessibilityState={{ selected: pane === item.pane }}
                    accessibilityLabel={item.label}
                    onPress={() => setPane(item.pane)}
                    style={[
                      styles.pane,
                      pane === item.pane && {
                        backgroundColor: colors.accentSoft,
                        borderColor: colors.accent,
                      },
                    ]}
                  >
                    {item.provider ? (
                      <ProviderBadge provider={item.provider} size={18} />
                    ) : (
                      <ComposerIcon
                        name={item.pane === "favorites" ? "star" : "list"}
                        color={colors.text2}
                        size={15}
                      />
                    )}
                    <AppText variant="caption" tone="text2" numberOfLines={1}>
                      {item.provider ?? item.label}
                    </AppText>
                  </Touchable>
                ))}
              </ScrollView>
            ) : null}
            {pane !== "roles" && !searching ? (
              <SegmentedControl
                accessibilityLabel="Sort models"
                segments={MODEL_SORTS.map((value) => ({ value, label: SORT_LABEL[value] }))}
                value={sort}
                onChange={onSort}
              />
            ) : null}
          </>
        ) : null}
        {notes.map((note) => (
          <AppText key={note} variant="caption" tone="muted" accessibilityRole="text">
            {note}
          </AppText>
        ))}
        {options.map((option) => (
          <OptionRow
            key={option.value}
            option={option}
            selected={option.value === selected}
            leading={
              option.value === AUTO_MODEL ? (
                <ComposerIcon name="brain" color={colors.accentText} size={18} />
              ) : (
                <View style={styles.inline}>
                  {option.providers.map((provider) => (
                    <ProviderBadge key={provider} provider={provider} size={20} />
                  ))}
                </View>
              )
            }
            onPress={() => chooseModel(option)}
            testID={`composer.session.model.${option.value}`}
          />
        ))}
      </Sheet>

      <Sheet
        title="Effort level"
        visible={open === "effort"}
        onClose={close}
        testID="composer.session.effortSheet"
      >
        {view.effort.options.length === 0 ? (
          <AppText variant="caption" tone="muted">
            No effort levels reported.
          </AppText>
        ) : null}
        {view.effort.options.map((option) => (
          <OptionRow
            key={option.value}
            option={option}
            selected={option.value === view.effort.current}
            leading={
              <EffortBrain
                level={
                  option.value === AUTO_EFFORT && view.effort.current === AUTO_EFFORT
                    ? view.effort.icon
                    : option.value
                }
                compact
              />
            }
            onPress={() => {
              close();
              onChange({ kind: "thinking", level: option.value });
            }}
            testID={`composer.session.effort.${option.value}`}
          />
        ))}
      </Sheet>

      <Sheet
        title="Approval mode"
        visible={open === "approval"}
        onClose={close}
        testID="composer.session.approvalSheet"
      >
        {view.approval.options.map((option) => (
          <OptionRow
            key={option.value}
            option={option}
            selected={option.value === view.approval.current}
            onPress={() => chooseApproval(option.value)}
            testID={`composer.session.approval.${option.value}`}
          />
        ))}
        {view.approval.current === null ? (
          <AppText variant="caption" tone="muted">
            {props.approvalDefault.loading
              ? "Reading the machine's approval mode…"
              : props.approvalDefault.error}
            {" No approval mode has been assumed. Choose a mode to override it for this thread."}
          </AppText>
        ) : null}
        <AppText variant="caption" tone="muted">
          Changing the approval mode restarts the agent.
        </AppText>
      </Sheet>

      <Sheet
        title="Context"
        visible={open === "context"}
        onClose={close}
        testID="composer.session.contextSheet"
      >
        <View>
          <AppText variant="footnote" weight="semibold">
            {view.context.modelLabel}
          </AppText>
          <AppText variant="caption" tone="muted">
            {view.context.live ? "Live model" : "Selected model"}
          </AppText>
        </View>
        <SwitchRow
          label="Auto-compaction"
          description={AUTO_COMPACTION_DESCRIPTION}
          value={view.context.autoCompaction}
          disabled={disabled.context}
          busy={pending.has("auto_compaction")}
          onChange={(enabled) => onChange({ kind: "auto_compaction", enabled })}
        />
        <SwitchRow
          label="Extended context"
          description={EXTENDED_CONTEXT_DESCRIPTION}
          value={view.context.extendedContext}
          disabled={disabled.context}
          busy={pending.has("extended_context")}
          onChange={(enabled) => onChange({ kind: "extended_context", enabled })}
        />
        <AppText variant="caption" tone="muted">
          {view.context.pricing.note}
        </AppText>
      </Sheet>

      <Sheet
        title="Prewalk"
        visible={open === "prewalk"}
        onClose={close}
        testID="composer.session.prewalkSheet"
      >
        <SwitchRow
          label="Prewalk"
          value={view.prewalk.enabled}
          disabled={disabled.prewalk}
          busy={pending.has("prewalk")}
          onChange={(enabled) => onChange(prewalkChange(settings, "enabled", enabled))}
        />
        <AppText variant="caption" tone="muted" accessibilityRole="header">
          Planning model
        </AppText>
        {view.prewalk.targets.map((target) => (
          <OptionRow
            key={`${target.group}:${target.value}`}
            option={{
              value: target.value,
              label: target.label,
              detail: target.group === "roles" ? "Role" : target.group === "models" ? "Model" : "",
              providers: [],
              disabled: target.disabled || disabled.prewalk,
            }}
            selected={target.value === view.prewalk.selectedTarget}
            onPress={() =>
              onChange(
                prewalkChange(settings, "target", target.value === "inherit" ? null : target.value),
              )
            }
          />
        ))}
      </Sheet>
    </>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    // The last pill scrolls clear of the bar's trailing fade.
    row: { gap: 4, paddingStart: SPACE.xxs, paddingEnd: ROW_FADE, alignItems: "center" },
    pillTarget: { minHeight: TOUCH_TARGET, justifyContent: "center" },
    pill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      height: 32,
      paddingHorizontal: SPACE.sm,
      borderRadius: RADII.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder,
      backgroundColor: colors.card,
      maxWidth: 200,
    },
    pillDisabled: { opacity: 0.6 },
    pillText: { flexShrink: 1 },
    inline: { flexDirection: "row", alignItems: "center", gap: 2 },
    sheet: { flex: 1, backgroundColor: colors.screen },
    sheetHeader: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: SPACE.md,
      paddingTop: SPACE.md,
    },
    sheetBody: { gap: SPACE.xs, padding: SPACE.md },
    panes: { gap: SPACE.xs, paddingVertical: SPACE.xxs },
    pane: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      minHeight: TOUCH_TARGET - 8,
      paddingHorizontal: SPACE.sm,
      borderRadius: RADII.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    option: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.sm,
      minHeight: TOUCH_TARGET,
      paddingHorizontal: SPACE.sm,
      paddingVertical: SPACE.xs,
      borderRadius: RADII.input,
    },
    optionLead: { minWidth: 28, alignItems: "center" },
    switchRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.sm,
      minHeight: TOUCH_TARGET,
    },
    flex: { flex: 1, minWidth: 0 },
  }),
);
