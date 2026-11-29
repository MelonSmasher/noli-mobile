import type { TodoStatus } from "@melonsmasher/noli-contracts";
import {
  flattenTodos,
  TaskDismissalTiming,
  type TodoTask,
} from "@melonsmasher/noli-presentation/timeline";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { TaskGlyph } from "../../../brand/TaskGlyph";
import { AppText } from "../../../ui/AppText";
import { SPACE, TOUCH_TARGET } from "../../../ui/metrics";
import { makeStyles } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { ComposerButton, Dock } from "../controls";
import type { ComposerPort } from "../port";
import { resultOf } from "../references";

/** The server's default for `task_dismissal.seconds` (changing it is Admin, on desktop). */
export const DEFAULT_DISMISS_SECONDS = 120;

/** One app-wide instance keeps observed completion times across remounts and threads. */
export const taskDismissal = new TaskDismissalTiming(() => Date.now());

const STATUS_LABEL: Record<TodoStatus, string> = {
  completed: "Completed",
  abandoned: "Abandoned",
  in_progress: "In progress",
  blocked: "Blocked",
  pending: "To do",
};

function statusLabel(task: TodoTask): string {
  return STATUS_LABEL[task.status] ?? "To do";
}

/** The machine's dismissal delay (`settings.get`), defaulting until it is read. */
function useDismissSeconds(port: ComposerPort): number {
  const [seconds, setSeconds] = useState(DEFAULT_DISMISS_SECONDS);
  const call = useRef(port.call);
  useLayoutEffect(() => {
    call.current = port.call;
  });
  useEffect(() => {
    if (!port.online) return;
    let cancelled = false;
    call
      .current(port.machineId, { command: "settings.get" })
      .then((result) => {
        const value = resultOf(result, "settings.get").result.task_dismissal?.seconds;
        if (!cancelled && typeof value === "number") setSeconds(value);
      })
      // Unreadable settings keep the server default.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [port.machineId, port.online]);
  return seconds;
}

/**
 * Desktop `TodoDock.svelte`: the agent's task list (`SessionInfo.todo_phases`)
 * as a current-task line, a strip of task marks and a phase-grouped
 * checklist. Dismissal is the durable, server-side `threads.dismiss_tasks`
 * for this binding, by hand or after the machine's delay once every task is
 * finished; hiding never clears OMP's tasks.
 */
export function TodoDock({ port }: { readonly port: ComposerPort }) {
  const styles = useStyles();
  const bindingId = port.thread?.binding_id ?? null;
  const tasks = useMemo(
    () => (port.childId === null ? flattenTodos(port.live?.session?.todo_phases ?? []) : []),
    [port.childId, port.live?.session?.todo_phases],
  );
  const items = useMemo(() => tasks.map(({ phase, text }) => ({ phase, text })), [tasks]);
  const identity = JSON.stringify(items);
  const dismissed = (port.thread?.presentation?.dismissed_task_lists ?? []).some(
    (list) => list.binding_id === bindingId && JSON.stringify(list.tasks) === identity,
  );
  const seconds = useDismissSeconds(port);
  const [expanded, setExpanded] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [error, setError] = useState("");
  const completed = tasks.filter((task) => task.status === "completed").length;
  const abandoned = tasks.filter((task) => task.status === "abandoned").length;
  const finished = tasks.length > 0 && completed + abandoned === tasks.length;
  const active = tasks.findIndex((task) => task.status === "in_progress");
  const open = tasks.findIndex(
    (task) => task.status !== "completed" && task.status !== "abandoned",
  );
  const current = active >= 0 ? active : open >= 0 ? open : Math.max(0, tasks.length - 1);
  // Follow native progress; browsing another task never changes the agent's list.
  const [selected, setSelected] = useState(current);
  const [followed, setFollowed] = useState(current);
  if (followed !== current) {
    setFollowed(current);
    setSelected(current);
  }
  const listKey = `${bindingId}\n${identity}`;
  const [shownList, setShownList] = useState(listKey);
  if (shownList !== listKey) {
    setShownList(listKey);
    setExpanded(false);
  }

  const latest = useRef({ port, bindingId, items });
  useLayoutEffect(() => {
    latest.current = { port, bindingId, items };
  });
  const dismiss = async () => {
    const now = latest.current;
    if (dismissing || !now.port.online || !now.bindingId) return;
    setDismissing(true);
    setError("");
    try {
      const outcome = await now.port.mutate({
        command: "threads.dismiss_tasks",
        thread_id: now.port.threadId,
        binding_id: now.bindingId,
        tasks: now.items,
      });
      if (outcome.state === "failed") setError(outcome.error.message);
      else if (outcome.state === "unresolved")
        setError("The machine did not confirm the dismissal.");
    } finally {
      setDismissing(false);
    }
  };
  const dismissRef = useRef(dismiss);
  useLayoutEffect(() => {
    dismissRef.current = dismiss;
  });

  // Auto-dismiss uses the same durable server-side dismissal as the button.
  useEffect(() => {
    if (!bindingId || dismissed || !port.online || !tasks.length) return;
    const remaining = taskDismissal.remaining(
      JSON.stringify([port.machineId, bindingId, identity]),
      finished,
      seconds,
    );
    if (remaining === null) return;
    const timer = setTimeout(() => void dismissRef.current(), remaining);
    return () => clearTimeout(timer);
  }, [
    bindingId,
    dismissed,
    finished,
    identity,
    port.machineId,
    port.online,
    seconds,
    tasks.length,
  ]);

  if (!tasks.length || !bindingId || dismissed) return null;
  const page = tasks[Math.min(selected, tasks.length - 1)]!;
  const phases = [...new Set(tasks.map((task) => task.phase))];

  return (
    <Dock accessibilityLabel="Agent tasks" testID="composer.todo">
      <View style={styles.header}>
        {expanded ? (
          <AppText variant="label" tone="muted" style={styles.flex}>
            {finished ? (abandoned > 0 ? "Task list finished" : "Tasks complete") : "Task list"}
          </AppText>
        ) : (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={`${page.text}, ${statusLabel(page)}`}
            accessibilityHint="Shows all tasks"
            accessibilityLiveRegion="polite"
            onPress={() => setExpanded(true)}
            style={[styles.current, styles.flex]}
          >
            <TaskGlyph status={page.status} label={statusLabel(page)} />
            <AppText variant="footnote" numberOfLines={1} style={styles.flex}>
              {page.text}
            </AppText>
          </Touchable>
        )}
        <ComposerButton
          icon="list"
          compact
          accessibilityLabel={expanded ? "Show current task" : "Show all tasks"}
          onPress={() => setExpanded(!expanded)}
        />
        <ComposerButton
          icon="close"
          compact
          accessibilityLabel="Dismiss tasks"
          accessibilityHint={port.online ? undefined : "Dismiss when the machine reconnects"}
          disabled={dismissing || !port.online}
          busy={dismissing}
          onPress={() => void dismiss()}
          testID="composer.todo.dismiss"
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityLabel={`Task progress: ${completed} of ${tasks.length} completed`}
        contentContainerStyle={styles.strip}
      >
        {tasks.map((task, index) => (
          <Touchable
            key={index}
            accessibilityRole="button"
            accessibilityState={{ selected: index === selected }}
            accessibilityLabel={`Task ${index + 1}: ${task.text} — ${statusLabel(task)}`}
            onPress={() => {
              setSelected(index);
              setExpanded(false);
            }}
            style={styles.mark}
          >
            <TaskGlyph status={task.status} />
          </Touchable>
        ))}
      </ScrollView>
      {expanded ? (
        <ScrollView style={styles.list} nestedScrollEnabled>
          {phases.map((phase) => (
            <View key={phase} style={styles.phase}>
              {phase ? (
                <AppText variant="caption" tone="muted" accessibilityRole="header">
                  {phase}
                </AppText>
              ) : null}
              {tasks
                .filter((task) => task.phase === phase)
                .map((task, index) => (
                  <View
                    key={index}
                    style={styles.task}
                    accessible
                    accessibilityLabel={`${task.text}, ${statusLabel(task)}${task.reason ? `, ${task.reason}` : ""}`}
                  >
                    <TaskGlyph status={task.status} label={statusLabel(task)} />
                    <View style={styles.flex}>
                      <AppText
                        variant="footnote"
                        tone={
                          task.status === "completed" || task.status === "abandoned"
                            ? "muted"
                            : "text"
                        }
                      >
                        {task.text}
                      </AppText>
                      {task.reason ? (
                        <AppText variant="caption" tone="muted">
                          {task.reason}
                        </AppText>
                      ) : null}
                    </View>
                  </View>
                ))}
            </View>
          ))}
        </ScrollView>
      ) : null}
      {error ? (
        <AppText variant="caption" tone="bad" accessibilityRole="alert">
          {error}
        </AppText>
      ) : null}
    </Dock>
  );
}

const useStyles = makeStyles(() =>
  StyleSheet.create({
    header: { flexDirection: "row", alignItems: "center", gap: SPACE.xxs },
    current: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, minHeight: TOUCH_TARGET },
    flex: { flex: 1, minWidth: 0 },
    strip: { gap: 2 },
    mark: { minWidth: 28, minHeight: 32, alignItems: "center", justifyContent: "center" },
    list: { maxHeight: 220 },
    phase: { gap: SPACE.xxs, paddingVertical: SPACE.xxs },
    task: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.xs },
  }),
);
