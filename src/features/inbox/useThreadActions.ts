import type { ThreadSummary } from "@melonsmasher/noli-contracts";
import { useNavigation } from "@react-navigation/native";
import { useMemo } from "react";
import { Alert } from "react-native";

import { useAppData } from "../../data";
import { playHaptic } from "../../ui/haptics";
import { failureSentence } from "./model/errors";
import {
  ACTION_LABEL,
  runLifecycle,
  type LifecycleAction,
  type LifecycleResult,
} from "./model/lifecycle";
import { inboxOverlays } from "./model/overlays";
import { inboxNotices } from "./notices";

/** The thread an action targets, with the machine it lives on. */
export interface LifecycleTarget {
  readonly machineId: string;
  /** The server answering for the machine (`ServerEntry.serverId`). */
  readonly serverId: string | null;
  readonly machineLabel: string;
  readonly thread: ThreadSummary;
  readonly online: boolean;
}

export interface ThreadActions {
  /** Runs one lifecycle command and reports anything other than success as a notice. */
  run(target: LifecycleTarget, action: LifecycleAction): Promise<LifecycleResult>;
  /**
   * Asks first, naming the thread and its machine; deletes only on
   * confirmation. `onConfirmed` runs as the delete starts (e.g. leave the thread).
   */
  confirmDelete(target: LifecycleTarget, onConfirmed?: () => void): void;
}

/**
 * Lifecycle actions for rows, the long-press menu, proposal and finish cards
 * and the Session sheet. Commands go through the operation journal; every
 * outcome names the machine it affected.
 */
export function useThreadActions(): ThreadActions {
  const data = useAppData();
  const navigation = useNavigation();
  return useMemo<ThreadActions>(() => {
    const run = async (target: LifecycleTarget, action: LifecycleAction) => {
      const result = await runLifecycle(
        {
          mutate: (machineId, command, opts) => data.mutate(machineId, command, opts),
          overlays: inboxOverlays,
          now: Date.now,
        },
        target,
        target.thread,
        action,
      );
      report(target, action, result, (created) =>
        navigation.navigate("Thread", { machine: target.machineId, thread: created.id }),
      );
      return result;
    };
    return {
      run,
      confirmDelete(target, onConfirmed) {
        const title = target.thread.title || "Untitled";
        Alert.alert(
          `Delete “${title}” on ${target.machineLabel}?`,
          "This can't be undone. Its dedicated worktree and all its files, including uncommitted changes, are deleted. Git branches and repository checkouts are kept.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Delete",
              style: "destructive",
              onPress: () => {
                onConfirmed?.();
                void run(target, { kind: "delete" });
              },
            },
          ],
        );
      },
    };
  }, [data, navigation]);
}

/** The notice for an outcome; success is silent except an approval, which offers its thread. */
export function report(
  target: LifecycleTarget,
  action: LifecycleAction,
  result: LifecycleResult,
  openCreated: (created: ThreadSummary) => void,
): void {
  const label = ACTION_LABEL[action.kind];
  const machine = target.machineLabel;
  switch (result.state) {
    case "ok":
      if (result.created) {
        const created = result.created;
        inboxNotices.show({
          tone: "info",
          title: `Opened “${created.title || "Untitled"}” on ${machine}`,
          action: { label: "Open", run: () => openCreated(created) },
        });
      }
      return;
    case "stale":
    case "failed":
      playHaptic("gitActionFailed");
      inboxNotices.show({
        tone: result.state === "stale" ? "warn" : "bad",
        title: failureSentence(label, machine, result.error),
      });
      return;
    case "unresolved":
      inboxNotices.show({
        tone: "warn",
        title: `${label}: no answer from ${machine}`,
        detail: "It may have run. Check it under Operations needing attention before trying again.",
      });
      return;
    case "offline":
      inboxNotices.show({
        tone: "warn",
        title: `${label}: ${machine} is offline. Nothing was sent.`,
      });
      return;
  }
}
