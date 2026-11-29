import { LegendList } from "@legendapp/list/react-native";
import type { ForgeFreshness } from "@melonsmasher/noli-contracts";
import { useCallback, type ReactNode } from "react";
import { Platform, RefreshControl, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusGlyph } from "../../brand/StatusGlyph";
import type { UiErrorLike } from "../../data";
import { NotPairedState } from "../../screens/NotPairedState";
import { AppText } from "../../ui/AppText";
import { EmptyState } from "../../ui/EmptyState";
import { ListRow } from "../../ui/ListRow";
import { CONTINUOUS_CORNERS, RADII, ROW, SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { StaleLabel } from "../../ui/StaleLabel";
import { makeStyles, useTheme } from "../../ui/theme";
import type { ProjectSession, ReadySession } from "./hooks";
import type { Status } from "./model/wording";

/** A Tasks route's static body (empty states, one operation's form) with pull to refresh. */
export function TasksScroll({
  children,
  refreshing = false,
  onRefresh,
  centred = false,
  testID,
}: {
  readonly children: ReactNode;
  readonly refreshing?: boolean;
  readonly onRefresh?: () => void;
  readonly centred?: boolean;
  readonly testID: string;
}) {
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
      refreshControl={
        onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined
      }
      testID={testID}
    >
      {children}
    </ScrollView>
  );
}

/** One row of a grouped section; `render` runs only while the row is inside the list's window. */
export interface TasksRow {
  readonly key: string;
  readonly render: () => ReactNode;
}

/** A grouped section (ListSection's look) whose rows are list items of their own. */
export interface TasksSection {
  readonly key: string;
  readonly title?: string;
  readonly footer?: string;
  /** On the section's title. */
  readonly testID?: string;
  readonly rows: readonly TasksRow[];
}

/**
 * A full-width item between sections: a form, a panel or a notice. It
 * unmounts when scrolled out of the window, so what it shows (typed text,
 * a pending confirmation) lives in the screen, never in the block.
 */
export interface TasksBlock {
  readonly key: string;
  readonly render: () => ReactNode;
}

export type TasksPart = TasksSection | TasksBlock;

/** What the list mounts: a section title or footer, one grouped row, or a block. */
type TasksItem =
  | {
      readonly type: "title";
      readonly key: string;
      readonly title: string | undefined;
      readonly testID: string | undefined;
      readonly gap: boolean;
    }
  | {
      readonly type: "row";
      readonly key: string;
      readonly render: () => ReactNode;
      readonly first: boolean;
      readonly last: boolean;
      readonly gap: boolean;
    }
  | { readonly type: "footer"; readonly key: string; readonly text: string }
  | {
      readonly type: "block";
      readonly key: string;
      readonly render: () => ReactNode;
      readonly gap: boolean;
    };

/**
 * Flattens parts into list items: a section becomes its title, one item
 * per row and its footer, so a long section mounts only the rows on screen.
 * `gap` puts the space between sections above every part but the list's first.
 */
function tasksItems(
  parts: readonly (TasksPart | null | false)[],
  afterHeader: boolean,
): TasksItem[] {
  const items: TasksItem[] = [];
  for (const part of parts) {
    if (!part) continue;
    const gap = afterHeader || items.length > 0;
    if (!("rows" in part)) {
      items.push({ type: "block", key: part.key, render: part.render, gap });
      continue;
    }
    const titled = part.title !== undefined || part.testID !== undefined;
    if (titled) {
      items.push({
        type: "title",
        key: `${part.key}:title`,
        title: part.title,
        testID: part.testID,
        gap,
      });
    }
    part.rows.forEach((row, index) =>
      items.push({
        type: "row",
        key: `${part.key}/${row.key}`,
        render: row.render,
        first: index === 0,
        last: index === part.rows.length - 1,
        gap: !titled && index === 0 && gap,
      }),
    );
    if (part.footer) items.push({ type: "footer", key: `${part.key}:footer`, text: part.footer });
  }
  return items;
}

/** A grouped row's estimated height before layout (ROW.minHeight plus a description line). */
const ESTIMATED_ROW = ROW.minHeight + SPACE.md;

/**
 * A populated Tasks route: a virtualised list (LegendList, as the inbox and
 * timeline use) of grouped sections and blocks, with the summary and the
 * forms that keep their own input as its header and footer. Native views
 * follow the rows on screen, not every row loaded (approval history pages,
 * CI jobs, board items).
 */
export function TasksList({
  header,
  parts,
  footer,
  refreshing = false,
  onRefresh,
  testID,
}: {
  readonly header?: ReactNode;
  readonly parts: readonly (TasksPart | null | false)[];
  readonly footer?: ReactNode;
  readonly refreshing?: boolean;
  readonly onRefresh?: () => void;
  readonly testID: string;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const items = tasksItems(parts, header != null);
  const renderItem = useCallback(
    ({ item }: { item: TasksItem }) => {
      switch (item.type) {
        case "title":
          return (
            <View style={[styles.title, item.gap && styles.gap]} testID={item.testID}>
              {item.title ? (
                <AppText variant="footnote" tone="muted" weight="medium">
                  {item.title}
                </AppText>
              ) : null}
            </View>
          );
        case "row":
          return (
            <View style={item.gap && styles.gap}>
              <View
                style={[styles.row, item.first && styles.rowFirst, item.last && styles.rowLast]}
              >
                {item.first ? null : <View style={styles.separator} />}
                {item.render()}
              </View>
            </View>
          );
        case "footer":
          return (
            <AppText variant="footnote" tone="muted" style={styles.footer}>
              {item.text}
            </AppText>
          );
        case "block":
          return <View style={item.gap && styles.gap}>{item.render()}</View>;
      }
    },
    [styles],
  );
  return (
    <LegendList
      data={items}
      keyExtractor={(item) => item.key}
      getItemType={(item) => item.type}
      renderItem={renderItem}
      estimatedItemSize={ESTIMATED_ROW}
      drawDistance={500}
      recycleItems={false}
      ListHeaderComponent={header ? <View style={styles.header}>{header}</View> : undefined}
      ListFooterComponent={footer ? <View style={styles.gap}>{footer}</View> : undefined}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      style={styles.screen}
      contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + SPACE.lg }]}
      refreshControl={
        onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined
      }
      testID={testID}
    />
  );
}

/**
 * A row whose trailing slot is its one status glyph. The tensed status is
 * the row's description unless the row has its own; identity never carries
 * a status badge.
 */
export function StatusRow({
  label,
  status,
  description,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly status: Status;
  /** Defaults to the status's own words. */
  readonly description?: string;
  readonly onPress?: () => void;
  readonly testID?: string;
}) {
  return (
    <ListRow
      label={label}
      description={description ?? status.label}
      accessory={
        <StatusGlyph
          kind={status.kind}
          label={status.label}
          testID={testID ? `${testID}.status` : undefined}
        />
      }
      {...(onPress ? { onPress } : {})}
      {...(testID ? { testID } : {})}
    />
  );
}

/**
 * How old the data on screen is: the phone's saved copy ("Last updated 5
 * min ago"), or the machine's own forge cache when it answered from it.
 */
export function Freshness({
  live,
  savedMs,
  forge,
  testID,
}: {
  readonly live: boolean;
  readonly savedMs: number | null;
  readonly forge?: ForgeFreshness | null;
  readonly testID?: string;
}) {
  if (!live && savedMs !== null) return <StaleLabel at={savedMs} testID={testID} />;
  if (forge?.state === "stale") {
    return (
      <AppText variant="caption" tone="muted" testID={testID}>
        {forge.reason === "offline"
          ? "The forge was unreachable; showing the machine's saved copy."
          : "The machine's saved copy, not checked with the forge yet."}
      </AppText>
    );
  }
  return null;
}

export function ErrorNotice({
  error,
  title = "Couldn't load",
  testID,
}: {
  readonly error: UiErrorLike | null;
  readonly title?: string;
  readonly testID?: string;
}) {
  if (!error) return null;
  return <Notice tone="bad" title={title} detail={error.message} testID={testID} />;
}

const SESSION_PROBLEM_TITLE = {
  account: "Forge account needed",
  mismatch: "The answer was for another repository",
  unchecked: "Couldn't check the forge account",
} as const;

/** Everything a Tasks route shows before its project is ready, or the route itself. */
export function SessionGate({
  machine,
  session,
  subject,
  testID,
  children,
}: {
  readonly machine: string;
  readonly session: ProjectSession;
  /** What the route shows, for the not-paired state ("this project's tasks"). */
  readonly subject: string;
  readonly testID: string;
  readonly children: (session: ReadySession) => ReactNode;
}) {
  switch (session.state) {
    case "ready":
      return children(session);
    case "unpaired":
      return (
        <TasksScroll centred testID={testID}>
          <NotPairedState machine={machine} subject={subject} testID={`${testID}.unavailable`} />
        </TasksScroll>
      );
    case "unsupported":
      return (
        <TasksScroll centred testID={testID}>
          <EmptyState
            title="Tasks isn't available"
            detail={session.reason}
            testID={`${testID}.unsupported`}
          />
        </TasksScroll>
      );
    case "missing":
      return (
        <TasksScroll centred testID={testID}>
          <EmptyState
            title={session.loading ? "Loading the project" : "Project not found"}
            detail={
              session.loading
                ? `Reading ${session.server.label}'s projects.`
                : `${session.server.label} has no such project. It may have been removed.`
            }
            testID={`${testID}.missing`}
          />
        </TasksScroll>
      );
    case "no-repository":
      return (
        <TasksScroll centred testID={testID}>
          <EmptyState
            title="No forge repository"
            detail={session.reason}
            testID={`${testID}.noRepository`}
          />
        </TasksScroll>
      );
    case "checking":
      return (
        <TasksScroll centred testID={testID}>
          <EmptyState
            title="Checking the forge account"
            detail={`Asking ${session.server.label} which account acts for ${session.project.name}.`}
            testID={`${testID}.checking`}
          />
        </TasksScroll>
      );
    case "account":
    case "mismatch":
    case "unchecked":
      return (
        <TasksScroll centred testID={testID}>
          <EmptyState
            title={SESSION_PROBLEM_TITLE[session.state]}
            detail={session.reason}
            {...(session.retry
              ? {
                  action: {
                    label: "Try again",
                    onPress: session.retry,
                    testID: `${testID}.${session.state}.retry`,
                  },
                }
              : {})}
            testID={`${testID}.${session.state}`}
          />
        </TasksScroll>
      );
  }
}

/** Untrusted provider text: shown verbatim and selectable, never interpreted. */
export function PlainText({
  children,
  mono = false,
}: {
  readonly children: string;
  readonly mono?: boolean;
}) {
  return (
    <AppText variant="footnote" mono={mono} selectable>
      {children}
    </AppText>
  );
}

/** A multi-line text input in the app's input style. */
export function TextArea({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  multiline = true,
  testID,
}: {
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly placeholder: string;
  readonly accessibilityLabel: string;
  readonly multiline?: boolean;
  readonly testID?: string;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.muted}
      accessibilityLabel={accessibilityLabel}
      multiline={multiline}
      style={[styles.input, multiline && styles.multiline]}
      testID={testID}
    />
  );
}

/** A labelled group of controls inside a card-like panel. */
export function Panel({
  title,
  children,
  testID,
}: {
  readonly title?: string;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.panel} testID={testID}>
      {title ? (
        <AppText variant="footnote" weight="semibold" tone="muted" accessibilityRole="header">
          {title}
        </AppText>
      ) : null}
      {children}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.screen },
    content: { gap: SPACE.lg, paddingHorizontal: SPACE.md, paddingTop: SPACE.md },
    list: { paddingHorizontal: SPACE.md, paddingTop: SPACE.md },
    header: { gap: SPACE.lg },
    gap: { paddingTop: SPACE.lg },
    title: {
      paddingBottom: SPACE.xs,
      paddingHorizontal: Platform.OS === "android" ? SPACE.md : SPACE.xs,
    },
    row: { overflow: "hidden", backgroundColor: colors.groupedSection, ...CONTINUOUS_CORNERS },
    rowFirst: {
      borderTopLeftRadius: RADII.groupedSection,
      borderTopRightRadius: RADII.groupedSection,
    },
    rowLast: {
      borderBottomLeftRadius: RADII.groupedSection,
      borderBottomRightRadius: RADII.groupedSection,
    },
    separator: {
      height: StyleSheet.hairlineWidth,
      marginLeft: ROW.paddingHorizontal,
      backgroundColor: colors.separator,
    },
    footer: { paddingTop: SPACE.xs, paddingHorizontal: SPACE.md },
    centred: { flexGrow: 1, justifyContent: "center" },
    input: {
      minHeight: 44,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.sm,
      borderRadius: RADII.input,
      backgroundColor: colors.groupedSection,
      color: colors.text,
      fontSize: 15,
    },
    multiline: { minHeight: 96, textAlignVertical: "top" },
    panel: {
      gap: SPACE.sm,
      padding: SPACE.md,
      borderRadius: RADII.card,
      backgroundColor: colors.card,
    },
  }),
);
