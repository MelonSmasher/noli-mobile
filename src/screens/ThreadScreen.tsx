import type { Project, ThreadSummary } from "@melonsmasher/noli-contracts";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useCallback, useLayoutEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useChangesBadge } from "../features/changes/hooks";
import { useThread } from "../data";
import { ThreadComposer } from "../features/composer";
import { LinkedInputNotice } from "../features/conversation/LinkedInput";
import { ConversationScreen, useThreadProject } from "../features/conversation/ConversationScreen";
import { useKeyboardDrag } from "../features/conversation/feed/keyboard-drag";
import { ProjectIcon } from "../features/projects/ProjectIcon";
import { statusLabel, useRadio } from "../features/radio/hooks";
import { useTasksEntry } from "../features/tasks/tasks-entry";
import { AppText } from "../ui/AppText";
import { ContextMenu, type ContextMenuItem } from "../ui/ContextMenu";
import { IconButton } from "../ui/IconButton";
import { useWindowLayout } from "../ui/layout";
import { MENU_IMAGES } from "../ui/menu-images";
import { SPACE, TOUCH_TARGET } from "../ui/metrics";
import { MonoMeta } from "../ui/MonoMeta";
import { useTheme } from "../ui/theme";

export interface ThreadParams extends Record<string, unknown> {
  /** The machine's instance id, as it appears in links (`thread/:machine/:thread`). */
  readonly machine: string;
  readonly thread: string;
}

export interface ThreadRouteParams extends ThreadParams {
  /** A request in the thread a link points at (`?input=<request id>`). */
  readonly input?: string;
}

export interface ChildThreadParams extends ThreadParams {
  readonly child: string;
  /**
   * The thread's session binding the child was opened under. Controls stay
   * bound to it: after the session is replaced the screen is read-only.
   * Absent on a deep link, where the first binding seen is used.
   */
  readonly binding?: string | null;
}

export { ChildThreadScreen } from "../features/agents/ChildThreadScreen";

/**
 * A thread: feed and docked Noli composer once its machine is
 * paired. The header (title, Changes, overflow menu) is part of the screen map;
 * its menu opens the feed's find bar.
 */
export function ThreadScreen({ route }: StaticScreenProps<ThreadRouteParams>) {
  const { machine, thread, input } = route.params;
  const { colors } = useTheme();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const summary = useThread(machine, thread, { enabled: focused }).thread;
  const project = useThreadProject(machine, summary?.project_id, { enabled: focused });
  const changes = useChangesBadge(machine, thread, { enabled: focused });
  const [findOpen, setFindOpen] = useState(false);
  const openFind = useCallback(() => setFindOpen(true), []);
  const closeFind = useCallback(() => setFindOpen(false), []);
  const keyboardDrag = useKeyboardDrag();
  useThreadHeader(route.params, true, summary, project, changes, openFind);
  return (
    <View style={{ flex: 1, backgroundColor: colors.screen }} testID="thread.screen">
      <ConversationScreen
        machineId={machine}
        threadId={thread}
        notices={
          input ? (
            <LinkedInputNotice
              machineId={machine}
              threadId={thread}
              requestId={input}
              enabled={focused}
            />
          ) : undefined
        }
        composer={
          <ThreadComposer
            machineId={machine}
            threadId={thread}
            childId={null}
            enabled={focused}
            inputNativeID={keyboardDrag.inputNativeID}
            onHeightChange={keyboardDrag.onComposerHeight}
          />
        }
        // The composer rides the keyboard less its own bottom safe-area padding.
        keyboardOffset={insets.bottom}
        keyboardDrag={keyboardDrag.drag}
        findOpen={findOpen}
        onCloseFind={closeFind}
      />
    </View>
  );
}

/**
 * The thread header, laid out as T3 Code's: back, a two-line
 * title, Changes with its count (T3's direct git control), and one overflow
 * menu for Find, Terminal, Agents, Tasks, Session and the radio. The overflow
 * button carries the running-agent count. Title, project, branch and counts
 * come from the thread once it loads; until then they are unknown and shown
 * as such.
 */
function useThreadHeader(
  params: ThreadParams,
  withActions: boolean,
  summary: ThreadSummary | null,
  project: Project | null,
  changes: number | string | undefined,
  onFind: () => void,
) {
  const navigation = useNavigation();
  const { width } = useWindowLayout();
  const title = summary?.title ?? null;
  const branch = summary?.workspace.branch ?? summary?.git?.branch ?? null;
  const activeAgents = summary?.active_agent_count;
  const attention = (summary?.waiting_agent_count ?? 0) > 0;
  const projectId = summary?.project_id ?? null;
  const titleWidth = threadTitleWidth(width);
  useLayoutEffect(() => {
    const actions = (
      <ThreadHeaderActions
        params={params}
        project={projectId}
        {...(activeAgents ? { activeAgents } : {})}
        {...(changes !== undefined ? { changes } : {})}
        agentNeedsAttention={attention}
        onFind={onFind}
      />
    );
    navigation.setOptions({
      headerTitle: () => (
        <ThreadTitle
          title={title}
          project={project}
          projectId={projectId}
          machine={params.machine}
          branch={branch}
          maxWidth={titleWidth}
        />
      ),
      ...(withActions ? { headerRight: () => actions } : {}),
    });
  }, [
    navigation,
    params,
    withActions,
    title,
    project,
    branch,
    activeAgents,
    attention,
    projectId,
    changes,
    titleWidth,
    onFind,
  ]);
}

/** The bar's side margin and the gap the bar keeps around its title. */
const BAR_MARGIN = SPACE.md + SPACE.xxs;
/** The trailing item: Changes and the overflow button. */
export const THREAD_ACTIONS_WIDTH = 2 * TOUCH_TARGET;

/**
 * The centred title's width: the window less the wider side (the two
 * trailing buttons) twice, so it never reaches the back button or the
 * actions at any phone width or text size (it truncates instead).
 */
export function threadTitleWidth(windowWidth: number): number {
  return Math.max(0, windowWidth - 2 * (BAR_MARGIN + THREAD_ACTIONS_WIDTH + SPACE.xs));
}

export interface ThreadTitleProps {
  /** The thread's title; unknown until the thread loads. */
  readonly title: string | null;
  /** The thread's project, once the machine's inbox names it. */
  readonly project: Project | null;
  /** The thread's project id; null for a project-less thread. */
  readonly projectId: string | null;
  readonly machine: string;
  readonly branch: string | null;
  /** The room the bar leaves the centred title (threadTitleWidth). */
  readonly maxWidth?: number;
}

/**
 * Two-line header title: title, then the project's icon (desktop's header
 * `ProjectBadge`) and Project · Machine · branch in mono.
 */
export function ThreadTitle({
  title,
  project,
  projectId,
  machine,
  branch,
  maxWidth,
}: ThreadTitleProps) {
  return (
    <View
      accessibilityRole="header"
      style={[styles.title, maxWidth !== undefined && { maxWidth }]}
      testID="thread.title"
    >
      <AppText
        variant="headline"
        weight="heavy"
        numberOfLines={1}
        maxFontSizeMultiplier={TITLE_MAX_SCALE}
        style={styles.centred}
      >
        {title ?? "Thread"}
      </AppText>
      <View style={styles.subtitle}>
        {projectId !== null ? (
          <ProjectIcon
            machineId={machine}
            project={project}
            fallbackId={projectId}
            size="inline"
            testID="thread.projectIcon"
          />
        ) : null}
        <View style={styles.shrink}>
          <MonoMeta
            parts={[project?.name ?? null, machine, branch]}
            maxFontSizeMultiplier={TITLE_MAX_SCALE}
            testID="thread.subtitle"
          />
        </View>
      </View>
    </View>
  );
}

/**
 * The bar is 44 pt high. The two lines (23 pt and 16 pt) stop growing at
 * 1.1× text scale, 42.9 pt together, as UIKit's own bar titles stop growing,
 * and truncate instead.
 */
const TITLE_MAX_SCALE = 1.1;

export interface ThreadHeaderActionsProps {
  readonly params: ThreadParams;
  /** Changed files: a count, "0" when clean, "—" before the first state; undefined shows no badge. */
  readonly changes?: number | string;
  readonly activeAgents?: number;
  readonly agentNeedsAttention?: boolean;
  /** The thread's project; Tasks only appears for threads in a project on a server that offers it. */
  readonly project: string | null;
  /** Opens the feed's find bar. */
  readonly onFind: () => void;
}

type ThreadMenuId = "find" | "terminal" | "agents" | "tasks" | "session" | "radio";

/** Changes with its count, and the overflow menu with the running-agent count. */
export function ThreadHeaderActions({
  params,
  changes,
  activeAgents,
  agentNeedsAttention = false,
  project,
  onFind,
}: ThreadHeaderActionsProps) {
  const navigation = useNavigation();
  const tasks = useTasksEntry(params.machine, project);
  const [radioSnapshot] = useRadio();
  // The menu's Radio entry: while a stream is loaded (playing, connecting, paused or failed).
  const radio = radioSnapshot.settings.enabled && radioSnapshot.status !== "stopped";
  const agents = activeAgents
    ? `${activeAgents} running${agentNeedsAttention ? ", needs attention" : ""}`
    : agentNeedsAttention
      ? "Needs attention"
      : undefined;
  const items: ContextMenuItem<ThreadMenuId>[] = [
    { id: "find", title: "Find in conversation", image: MENU_IMAGES.find },
    { id: "terminal", title: "Terminal", image: MENU_IMAGES.terminal },
    {
      id: "agents",
      title: "Agents",
      image: MENU_IMAGES.agents,
      ...(agents ? { subtitle: agents } : {}),
    },
    ...(tasks ? [{ id: "tasks" as const, title: tasks.title, image: tasks.image }] : []),
    { id: "session", title: "Session", image: MENU_IMAGES.session },
    ...(radio
      ? [
          {
            id: "radio" as const,
            title: "Radio",
            image: MENU_IMAGES.radio,
            subtitle: statusLabel(radioSnapshot.status),
          },
        ]
      : []),
  ];
  const open = (id: ThreadMenuId) => {
    switch (id) {
      case "find":
        return onFind();
      case "terminal":
        return navigation.navigate("Terminal", params);
      case "agents":
        return navigation.navigate("Agents", params);
      case "tasks":
        return project
          ? navigation.navigate("Tasks", { machine: params.machine, project })
          : undefined;
      case "session":
        return navigation.navigate("SessionSheet", params);
      case "radio":
        return navigation.navigate("RadioPlayer");
    }
  };
  return (
    <View style={styles.actions} testID="thread.actions">
      <IconButton
        icon="changes"
        accessibilityLabel="Changes"
        badge={changes}
        onPress={() => navigation.navigate("Changes", params)}
        testID="thread.changes"
      />
      <ContextMenu
        trigger="press"
        title="Thread"
        items={items}
        onSelect={open}
        testID="thread.more"
      >
        {(openMenu) => (
          <IconButton
            icon="more"
            accessibilityLabel="More"
            badge={activeAgents}
            badgeLabel={activeAgents ? `${activeAgents} agents running` : undefined}
            attention={agentNeedsAttention}
            onPress={openMenu}
            testID="thread.moreButton"
          />
        )}
      </ContextMenu>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { alignItems: "center" },
  centred: { textAlign: "center" },
  subtitle: { flexDirection: "row", alignItems: "center", gap: SPACE.xxs, maxWidth: "100%" },
  shrink: { flexShrink: 1 },
  actions: { flexDirection: "row", alignItems: "center" },
});
