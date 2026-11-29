import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  Alert,
  Platform,
  RefreshControl,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

import { useAppData, useDraftThreadIdsFor, useInboxes, useServers } from "../../data";
import { useGlassHeaderOverlap } from "../../navigation/options";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { AppText } from "../../ui/AppText";
import { ContextMenu } from "../../ui/ContextMenu";
import { EmptyState } from "../../ui/EmptyState";
import { IconButton } from "../../ui/IconButton";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { SectionHeader } from "../../ui/SectionHeader";
import { makeStyles } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { usePruneProjectIcons } from "../projects/ProjectIcon";
import { HomeSearchToolbar } from "./FilterMenu";
import { homeControls, SETTLED_PAGE, useHomeControls } from "./home-controls";
import { InboxRow, type RowVariant } from "./InboxRow";
import { RenameSheet, SnoozeSheet } from "./LifecycleSheets";
import { bulkConsequence, bulkSummary, freezeBulk, runBulk, type BulkAction } from "./model/bulk";
import {
  buildInbox,
  machineConnecting,
  type InboxRow as Row,
  type InboxView,
  type MachineInbox,
} from "./model/inbox";
import { runLifecycle } from "./model/lifecycle";
import { inboxOverlays, overlayScope } from "./model/overlays";
import type { RowActionId } from "./model/row-actions";
import { nextSnoozeTick } from "./model/snooze";
import { lineStatus, type LineStatus } from "./model/status";
import { ThreadOrder } from "./model/thread-order";
import { inboxNotices, useInboxNotice } from "./notices";
import { useThreadActions, type LifecycleTarget } from "./useThreadActions";

/**
 * A Home list entry: a shelf header, a row with its minute-precomputed
 * status, or the settled shelf's "Show more".
 */
export type HomeItem =
  | {
      readonly type: "header";
      readonly key: string;
      readonly shelf: "snoozed" | "settled";
      readonly count: number;
      readonly collapsed: boolean;
    }
  | {
      readonly type: "row";
      readonly key: string;
      readonly row: Row;
      readonly status: LineStatus;
      /** T3's row variants: "card" (three lines) on Active, "slim" (one line) on the shelves. */
      readonly variant: RowVariant;
      /** A hairline under the row: only between two Active rows (T3 `showTrailingDivider`). */
      readonly divider: boolean;
      /** Line 3 names the machine only when more than one is paired (T3 `environmentLabel`). */
      readonly showMachine: boolean;
    }
  | { readonly type: "more"; readonly key: string; readonly hidden: number };

const ROW_HEIGHT = 96;
/** The content's end when no floating chrome covers it (the stress route). */
const DEFAULT_BOTTOM_INSET = SPACE.xl;
const EMPTY_DRAFTS: ReadonlySet<string> = new Set();

export interface HomeItemsOptions {
  readonly collapsed: { readonly snoozed: boolean; readonly settled: boolean };
  /** Settled rows shown while the shelf is open; "Show more" lists the rest by pages. */
  readonly settledLimit: number;
  readonly showMachine: boolean;
}

/**
 * The Home list (T3 `buildThreadListV2ListItems`): Active rows, then
 * collapsible Snoozed (n) and Settled (n), the settled shelf paged with
 * "Show more (n settled hidden)". Each row carries its own clock text so a
 * minute tick only changes the rows whose text changed, and rows compare by
 * value (LegendList itemsAreEqual).
 */
export function homeItems(
  view: Pick<InboxView, "active" | "snoozed" | "settled">,
  options: HomeItemsOptions,
  now: number,
): HomeItem[] {
  const items: HomeItem[] = [];
  const row = (entry: Row, variant: RowVariant, divider: boolean): HomeItem => ({
    type: "row",
    key: entry.key,
    row: entry,
    status: lineStatus(entry, now),
    variant,
    divider,
    showMachine: options.showMachine,
  });
  view.active.forEach((entry, index) =>
    items.push(row(entry, "card", index < view.active.length - 1)),
  );
  for (const shelf of ["snoozed", "settled"] as const) {
    const rows = view[shelf];
    if (!rows.length) continue;
    const collapsed = options.collapsed[shelf];
    items.push({ type: "header", key: `shelf:${shelf}`, shelf, count: rows.length, collapsed });
    if (collapsed) continue;
    const shown = shelf === "settled" ? rows.slice(0, options.settledLimit) : rows;
    for (const entry of shown) items.push(row(entry, "slim", false));
    if (shown.length < rows.length) {
      items.push({ type: "more", key: "settled:more", hidden: rows.length - shown.length });
    }
  }
  return items;
}

export function homeItemsEqual(a: HomeItem, b: HomeItem): boolean {
  if (a.type === "header" && b.type === "header") {
    return a.key === b.key && a.count === b.count && a.collapsed === b.collapsed;
  }
  if (a.type === "more" && b.type === "more") return a.hidden === b.hidden;
  if (a.type !== "row" || b.type !== "row") return false;
  const x = a.row;
  const y = b.row;
  return (
    a.key === b.key &&
    a.variant === b.variant &&
    a.divider === b.divider &&
    a.showMachine === b.showMachine &&
    x.thread === y.thread &&
    x.project === y.project &&
    x.machineLabel === y.machineLabel &&
    x.online === y.online &&
    x.connecting === y.connecting &&
    x.savedMs === y.savedMs &&
    x.hasDraft === y.hasDraft &&
    x.pending === y.pending &&
    x.shelf === y.shelf &&
    a.status.label === b.status.label
  );
}

/** Ticks once a minute, and exactly at the next snooze expiry, while Home is visible. */
function useClock(visible: boolean, snoozeUntils: readonly (number | null | undefined)[]): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!visible) return;
    const current = Date.now();
    // Coming back into view after a minute or more catches up at once.
    const delay =
      current - now >= 60_000
        ? 0
        : (nextSnoozeTick(snoozeUntils, current) ?? 60_000 - (current % 60_000));
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [visible, snoozeUntils, now]);
  return now;
}

/**
 * Home: one inbox across every paired machine (T3 anatomy,
 * Noli status). Live while visible; covered by a thread or sheet, it drops its
 * subscriptions and holds the last rows (T3 home-route-visibility).
 */
export function InboxScreen({
  banner,
  bottomInset,
  onScroll,
}: Pick<InboxListProps, "banner" | "bottomInset" | "onScroll">) {
  const visible = useRouteVisible();
  const data = useAppData();
  const servers = useServers();
  const machineIds = useMemo(() => servers.map((server) => server.machineId), [servers]);
  const inboxes = useInboxes(machineIds, { enabled: visible });
  const drafts = useDraftThreadIdsFor(machineIds);
  const machines = useMemo<MachineInbox[]>(
    () =>
      servers.map((server) => {
        const inbox = inboxes.get(server.machineId);
        return {
          machineId: server.machineId,
          serverId: server.serverId,
          label: server.label,
          online: server.online,
          connecting: machineConnecting(server.connection.state),
          source: inbox?.source ?? "none",
          savedMs: inbox?.savedMs ?? server.cachedAtMs,
          projects: inbox?.projects ?? [],
          threads: inbox?.threads ?? [],
          draftThreadIds: drafts.get(server.machineId) ?? EMPTY_DRAFTS,
        };
      }),
    [servers, inboxes, drafts],
  );
  usePruneProjectIcons(machines);
  // Wakes offline machines and resumes connected shells; rows and their
  // dates change only when real data arrives.
  const refresh = useCallback(
    () => Promise.allSettled(machineIds.map((id) => data.refresh(id))).then(() => undefined),
    [data, machineIds],
  );
  return (
    <InboxList
      visible={visible}
      servers={servers}
      machines={machines}
      banner={banner}
      onRefresh={refresh}
      bottomInset={bottomInset}
      onScroll={onScroll}
    />
  );
}

/** What the list needs to know about each paired machine (`ServerEntry`, structurally). */
export interface InboxServer {
  readonly machineId: string;
  readonly label: string;
  readonly online: boolean;
  readonly connection: { readonly state: string };
  readonly cachedAtMs: number | null;
}

export interface InboxListProps {
  readonly visible: boolean;
  readonly servers: readonly InboxServer[];
  readonly machines: readonly MachineInbox[];
  /**
   * Heads the list, below search and filters: Home's forge-approval banner.
   * It renders nothing while nothing waits, so it insets itself.
   */
  readonly banner?: ReactNode;
  readonly onRefresh: () => Promise<void>;
  /**
   * Space the content ends with, past the last row: Home's bottom bar (iOS)
   * or floating New thread button (Android) floats over the list's end.
   */
  readonly bottomInset?: number;
  /** Home's Android FAB folds and unfolds with the list's scrolling. */
  readonly onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
}

/**
 * The inbox body for a set of machines: shelves, rows, search, filters,
 * sheets and bulk actions. Home feeds it from src/data; the development and
 * preview stress route feeds it a large generated inbox.
 */
export function InboxList({
  visible,
  servers,
  machines,
  banner,
  onRefresh,
  bottomInset = DEFAULT_BOTTOM_INSET,
  onScroll,
}: InboxListProps) {
  const navigation = useNavigation();
  const data = useAppData();
  const actions = useThreadActions();
  const controls = useHomeControls();
  const overlayVersion = useSyncExternalStore(inboxOverlays.subscribe, inboxOverlays.getVersion);
  const [order] = useState(() => new ThreadOrder());
  const notice = useInboxNotice();
  const [snoozeTarget, setSnoozeTarget] = useState<LifecycleTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<LifecycleTarget | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [bulkRunning, setBulkRunning] = useState(false);
  // Home's header is see-through where Liquid Glass draws it (GLASS_HEADER);
  // a plain view (the unpaired state) must start below it. The list insets itself.
  const underHeader = useGlassHeaderOverlap();
  const contentStyle = useMemo(() => ({ paddingBottom: bottomInset }), [bottomInset]);

  // Reply rows give way once each machine's stream has caught up.
  useEffect(() => {
    for (const machine of machines) {
      inboxOverlays.prune(
        overlayScope(machine.machineId, machine.serverId),
        new Map(machine.threads.map((thread) => [thread.id, thread])),
        machine.source === "live",
      );
    }
  }, [machines]);

  const snoozeUntils = useMemo(
    () => machines.flatMap((machine) => machine.threads.map((thread) => thread.snoozed_until_ms)),
    [machines],
  );
  const now = useClock(visible, snoozeUntils);
  const view = useMemo(
    () => buildInbox(machines, inboxOverlays, order, controls.filters, now),
    // overlayVersion: the overlay store is mutable; its version is the dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [machines, controls.filters, now, overlayVersion, order],
  );
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  // The header's filter menu lists what this inbox has; a covered Home
  // publishes again when it comes back into view.
  useEffect(() => {
    if (!visible) return;
    const { machines: options, projects, hasProjectless } = view;
    homeControls.publishOptions({ machines: options, projects, hasProjectless });
  }, [visible, view]);
  const showMachine = servers.length > 1;
  const items = useMemo(
    () =>
      homeItems(
        view,
        {
          collapsed: { snoozed: controls.snoozedCollapsed, settled: controls.settledCollapsed },
          settledLimit: controls.settledLimit,
          showMachine,
        },
        now,
      ),
    [
      view,
      controls.snoozedCollapsed,
      controls.settledCollapsed,
      controls.settledLimit,
      showMachine,
      now,
    ],
  );

  const openRow = useCallback(
    (row: Row) => navigation.navigate("Thread", { machine: row.machineId, thread: row.thread.id }),
    [navigation],
  );
  const onAction = useCallback(
    (row: Row, id: RowActionId) => {
      const target: LifecycleTarget = row;
      switch (id) {
        case "snooze":
          return setSnoozeTarget(target);
        case "rename":
          return setRenameTarget(target);
        case "delete":
          return actions.confirmDelete(target);
        case "approveOpen":
        case "dismissOpen": {
          const proposal = row.thread.pending_thread_open;
          if (proposal) void actions.run(target, { kind: id, requestId: proposal.request_id });
          return;
        }
        case "cancelFinish": {
          const finish = row.thread.pending_finish;
          if (finish) void actions.run(target, { kind: id, requestId: finish.request_id });
          return;
        }
        default:
          void actions.run(target, { kind: id });
      }
    },
    [actions],
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh]);

  const runBulkAction = useCallback(
    (action: BulkAction) => {
      const targets = freezeBulk(viewRef.current.settled, Date.now());
      if (!targets.length) return;
      const noun = `${targets.length} settled ${targets.length === 1 ? "thread" : "threads"}`;
      const verb = action === "archive" ? "Archive" : "Delete";
      Alert.alert(
        `${verb} ${noun}?`,
        `${noun[0]!.toUpperCase()}${noun.slice(1)} matching the current search and filters. ${bulkConsequence(action)} Offline or changed threads are skipped.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: `${verb} ${targets.length}`,
            style: action === "delete" ? "destructive" : "default",
            onPress: () => {
              setBulkRunning(true);
              void runBulk(targets, action, {
                current: (target) => {
                  const row = viewRef.current.byKey.get(target.key);
                  // A thread of another server under the same machine is not this batch's.
                  const same = row !== undefined && row.serverId === target.serverId;
                  return { online: row?.online ?? false, thread: same ? row.thread : null };
                },
                run: (target, thread) =>
                  runLifecycle(
                    {
                      mutate: (machineId, command, opts) => data.mutate(machineId, command, opts),
                      overlays: inboxOverlays,
                      now: Date.now,
                    },
                    target,
                    thread,
                    { kind: action },
                    target.revision,
                  ),
                now: Date.now,
              })
                .then((result) =>
                  inboxNotices.show({
                    tone: result.failed ? "bad" : result.skipped ? "warn" : "info",
                    title: bulkSummary(result),
                  }),
                )
                .finally(() => setBulkRunning(false));
            },
          },
        ],
      );
    },
    [data],
  );

  const renderItem = useCallback(
    ({ item }: { item: HomeItem }) =>
      item.type === "header" ? (
        <ShelfHeader item={item} onBulk={runBulkAction} bulkRunning={bulkRunning} />
      ) : item.type === "more" ? (
        <ShowMoreSettled hidden={item.hidden} />
      ) : (
        <InboxRow
          key={item.key}
          row={item.row}
          status={item.status}
          variant={item.variant}
          divider={item.divider}
          showMachine={item.showMachine}
          onOpen={openRow}
          onAction={onAction}
        />
      ),
    [openRow, onAction, runBulkAction, bulkRunning],
  );

  const header = (
    <View style={styles.header}>
      {Platform.OS === "android" ? <HomeSearchToolbar /> : null}
      {banner}
      {notice ? (
        <View style={styles.banner}>
          <Notice
            tone={notice.tone}
            title={notice.title}
            detail={
              notice.action
                ? `${notice.detail ?? ""}${notice.detail ? " " : ""}Tap to ${notice.action.label.toLowerCase()}.`
                : notice.detail
            }
            onPress={() => {
              notice.action?.run();
              inboxNotices.dismiss(notice.id);
            }}
            testID="inbox.notice"
          />
        </View>
      ) : null}
    </View>
  );

  let empty: ReactElement | null = null;
  if (servers.length === 0) {
    empty = (
      <EmptyState
        title="No machines paired"
        detail="Machines you pair with this phone will appear here, with their threads in one inbox."
        action={{
          label: "Pair a machine",
          onPress: () => navigation.navigate("Onboarding"),
          testID: "home.pair",
        }}
        testID="home.empty"
      />
    );
  } else if (view.total === 0) {
    const waiting = machines.every((machine) => machine.source === "none");
    const connecting = servers.some(
      (server) =>
        server.connection.state === "connecting" || server.connection.state === "reconnecting",
    );
    empty =
      waiting && connecting ? (
        <EmptyState
          title="Loading threads"
          detail="Waiting for your machines to send their inboxes."
          testID="home.loading"
        />
      ) : waiting && !servers.some((server) => server.online) ? (
        <EmptyState
          title="Machines offline"
          detail="Threads appear once a machine connects. Pull down to try again."
          testID="home.offline"
        />
      ) : (
        <EmptyState
          title="No threads yet"
          detail="Start a thread on one of your machines."
          action={{
            label: "New thread",
            onPress: () => navigation.navigate("NewThread"),
            testID: "home.emptyCompose",
          }}
          testID="home.noThreads"
        />
      );
  } else if (items.length === 0) {
    const { search, ...filters } = controls.filters;
    const searching = search.trim() !== "";
    const filtering = Object.values(filters).some((value) => value !== null);
    empty = (
      <EmptyState
        title="No matching threads"
        detail={
          searching && !filtering
            ? "Nothing on any machine matches this search."
            : "Nothing on any machine matches this search and these filters."
        }
        action={{
          label: searching
            ? filtering
              ? "Clear search and filters"
              : "Clear search"
            : "Clear filters",
          onPress: () => homeControls.clearMatching(),
          testID: "home.clearFilters",
        }}
        testID="home.noMatches"
      />
    );
  }

  // Nothing paired: onboarding's entry point, outside the list so it never
  // waits on list layout (e2e and XCUITest wait on home.empty / home.pair).
  if (servers.length === 0) {
    return (
      <View
        style={[styles.fill, styles.empty, { paddingTop: underHeader + SPACE.xl }]}
        testID="home.screen"
      >
        {empty}
      </View>
    );
  }

  return (
    // A real native view (never flattened): in a form sheet (the inbox stress
    // route under Settings), react-native-screens on iOS 26+ sizes the
    // sheet's scroll view by its siblings, taking the first as a header. With
    // this view flattened away the list became the second child and was
    // shrunk to the 70 pt left below it, so nothing showed.
    <View style={styles.fill} collapsable={false} testID="home.screen">
      <LegendList
        data={items}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        getItemType={(item) => item.type}
        itemsAreEqual={homeItemsEqual}
        estimatedItemSize={ROW_HEIGHT}
        recycleItems
        drawDistance={1_000}
        ListHeaderComponent={header}
        ListEmptyComponent={empty ? <View style={styles.empty}>{empty}</View> : null}
        contentInsetAdjustmentBehavior="automatic"
        // The search keyboard raises the list's end with it (iOS), so the last
        // rows still scroll clear of the keyboard and the bar riding it.
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        // With the search keyboard up, a tap on a button in the list (Clear
        // search, a row) acts at once instead of only dismissing the keyboard.
        keyboardShouldPersistTaps="handled"
        refreshControl={
          servers.length > 0 ? (
            <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />
          ) : undefined
        }
        // Unthrottled: LegendList's own throttle would drop a quick reversal,
        // leaving the FAB folded on the way back up.
        onScroll={onScroll}
        contentContainerStyle={contentStyle}
        testID="inbox.list"
      />
      <SnoozeSheet
        target={snoozeTarget}
        onClose={() => setSnoozeTarget(null)}
        onSnooze={(target, untilMs) => void actions.run(target, { kind: "snooze", untilMs })}
      />
      <RenameSheet
        target={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRename={(target, title) => void actions.run(target, { kind: "rename", title })}
      />
    </View>
  );
}

function ShelfHeader({
  item,
  onBulk,
  bulkRunning,
}: {
  readonly item: Extract<HomeItem, { type: "header" }>;
  readonly onBulk: (action: BulkAction) => void;
  readonly bulkRunning: boolean;
}) {
  const title = item.shelf === "snoozed" ? "Snoozed" : "Settled";
  const toggle = () =>
    homeControls.update((state) =>
      item.shelf === "snoozed"
        ? { ...state, snoozedCollapsed: !state.snoozedCollapsed }
        : { ...state, settledCollapsed: !state.settledCollapsed },
    );
  return (
    <View style={styles.shelf}>
      <View style={styles.fill}>
        <SectionHeader
          title={title}
          count={item.count}
          collapsed={item.collapsed}
          onToggle={toggle}
          testID={`inbox.shelf.${item.shelf}`}
        />
      </View>
      {item.shelf === "settled" ? (
        <ContextMenu
          trigger="press"
          title={`${item.count} settled matching the current search and filters`}
          items={[
            { id: "archive", title: `Archive ${item.count}…`, disabled: bulkRunning },
            {
              id: "delete",
              title: `Delete ${item.count}…`,
              destructive: true,
              disabled: bulkRunning,
            },
          ]}
          onSelect={onBulk}
          testID="inbox.settled.bulk"
        >
          <IconButton
            icon="more"
            accessibilityLabel="Settled thread actions"
            onPress={() => undefined}
          />
        </ContextMenu>
      ) : null}
    </View>
  );
}

/** The settled shelf's next page (T3 `ThreadListV2ShowMoreRow`, items 269-293). */
function ShowMoreSettled({ hidden }: { readonly hidden: number }) {
  const styles = useShowMoreStyles();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={`Show ${Math.min(hidden, SETTLED_PAGE)} more settled threads`}
      onPress={() => homeControls.showMoreSettled()}
      style={styles.more}
      testID="inbox.settled.more"
    >
      <AppText variant="caption" tone="muted" weight="medium">
        Show more ({hidden} settled hidden)
      </AppText>
    </Touchable>
  );
}

const useShowMoreStyles = makeStyles((colors) =>
  StyleSheet.create({
    more: {
      marginHorizontal: SPACE.md,
      marginTop: SPACE.xs,
      alignItems: "center",
      paddingVertical: SPACE.sm,
      borderRadius: 10,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: colors.border,
    },
  }),
);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { gap: SPACE.xs, paddingBottom: SPACE.xs },
  banner: { paddingHorizontal: SPACE.md },
  shelf: { flexDirection: "row", alignItems: "center", paddingRight: SPACE.xxs },
  empty: { paddingTop: SPACE.xl, paddingHorizontal: SPACE.md },
});
