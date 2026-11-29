import type { ThreadSummary } from "@melonsmasher/noli-contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { useServer } from "../../data";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ContextMenu } from "../../ui/ContextMenu";
import { SPACE } from "../../ui/metrics";
import { RenameSheet, SnoozeSheet } from "./LifecycleSheets";
import { isSnoozed } from "./model/snooze";
import { pendingFinishLabel, rowMenu, type RowActionId } from "./model/row-actions";
import { relativeTime } from "./model/status";
import { useThreadActions, type LifecycleTarget } from "./useThreadActions";
import { useNow } from "./useNow";

function useTarget(machineId: string, thread: ThreadSummary): LifecycleTarget {
  const server = useServer(machineId);
  return {
    machineId,
    serverId: server?.serverId ?? null,
    machineLabel: server?.label ?? machineId,
    thread,
    online: server?.online ?? false,
  };
}

/** Actions after which the open thread has left the inbox shelf it was on: Home comes back. */
const LEAVES_SHELF: ReadonlySet<RowActionId> = new Set(["settle", "archive", "snooze", "delete"]);

/**
 * The open thread's lifecycle actions for the Session sheet overflow:
 * rename, settle/unsettle, snooze/unsnooze, archive, delete (confirmed,
 * naming the machine) and cancel a requested finish. Settling, archiving,
 * snoozing or deleting pops to Home at once; the result never navigates,
 * so a late reply for a thread the user left can't move them.
 */
export function ThreadActionsMenu({
  machineId,
  thread,
  children,
}: {
  readonly machineId: string;
  readonly thread: ThreadSummary;
  /** The menu's trigger (e.g. an overflow IconButton). */
  readonly children: ReactNode;
}) {
  const navigation = useNavigation();
  const actions = useThreadActions();
  const target = useTarget(machineId, thread);
  const [snoozing, setSnoozing] = useState<LifecycleTarget | null>(null);
  const [renaming, setRenaming] = useState<LifecycleTarget | null>(null);
  const now = useNow();
  const items = rowMenu({
    ...target,
    shelf: isSnoozed(thread, now) ? "snoozed" : thread.settlement.settled ? "settled" : "active",
    pending: false,
  }).filter((item) => item.id !== "approveOpen" && item.id !== "dismissOpen");
  const popHome = () => navigation.dispatch(StackActions.popTo("Home"));
  const select = (id: RowActionId) => {
    switch (id) {
      case "rename":
        return setRenaming(target);
      case "snooze":
        return setSnoozing(target);
      case "delete":
        return actions.confirmDelete(target, popHome);
      case "cancelFinish": {
        const finish = thread.pending_finish;
        if (finish)
          void actions.run(target, { kind: "cancelFinish", requestId: finish.request_id });
        return;
      }
      case "approveOpen":
      case "dismissOpen":
        return;
      default:
        if (LEAVES_SHELF.has(id)) popHome();
        void actions.run(target, { kind: id });
    }
  };
  return (
    <>
      <ContextMenu
        trigger="press"
        title={`${thread.title || "Untitled"} · ${target.machineLabel}`}
        items={items}
        onSelect={select}
        testID="thread.actions"
      >
        {children}
      </ContextMenu>
      <SnoozeSheet
        target={snoozing}
        onClose={() => setSnoozing(null)}
        onSnooze={(next, untilMs) => {
          popHome();
          void actions.run(next, { kind: "snooze", untilMs });
        }}
      />
      <RenameSheet
        target={renaming}
        onClose={() => setRenaming(null)}
        onRename={(next, title) => void actions.run(next, { kind: "rename", title })}
      />
    </>
  );
}

/**
 * A thread-open proposal (`pending_thread_open`) as a card in the thread:
 * title, problem and request time, with Open thread (`threads.approve_open`,
 * then an offer to open the created thread) and Dismiss. A stale or replaced
 * request fails safely with a notice; the stream then shows the current one.
 */
export function ThreadOpenProposalCard({
  machineId,
  thread,
}: {
  readonly machineId: string;
  readonly thread: ThreadSummary;
}) {
  const navigation = useNavigation();
  const actions = useThreadActions();
  const target = useTarget(machineId, thread);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<ThreadSummary | null>(null);
  const proposal = thread.pending_thread_open;
  const now = useNow();
  if (created) {
    return (
      <Card testID="thread.proposal.created">
        <AppText variant="body" weight="semibold">
          Opened “{created.title || "Untitled"}” on {target.machineLabel}
        </AppText>
        <View style={styles.actions}>
          <Button label="Not now" tone="neutral" onPress={() => setCreated(null)} />
          <Button
            label="Open"
            onPress={() =>
              navigation.dispatch(
                StackActions.push("Thread", { machine: machineId, thread: created.id }),
              )
            }
            testID="thread.proposal.open"
          />
        </View>
      </Card>
    );
  }
  if (!proposal) return null;
  const answer = async (approve: boolean) => {
    setBusy(true);
    const result = await actions.run(
      target,
      approve
        ? { kind: "approveOpen", requestId: proposal.request_id }
        : { kind: "dismissOpen", requestId: proposal.request_id },
    );
    setBusy(false);
    if (result.state === "ok" && result.created) setCreated(result.created);
  };
  return (
    <Card testID="thread.proposal">
      <AppText variant="caption" tone="muted">
        The agent proposes a new thread · {relativeTime(proposal.requested_ms, now)}
      </AppText>
      <AppText variant="body" weight="semibold">
        {proposal.title}
      </AppText>
      <AppText variant="footnote" tone="text2">
        {proposal.problem}
      </AppText>
      <View style={styles.actions}>
        <Button
          label="Dismiss"
          tone="neutral"
          disabled={busy || !target.online}
          onPress={() => void answer(false)}
          testID="thread.proposal.dismiss"
        />
        <Button
          label="Open thread"
          busy={busy}
          disabled={busy || !target.online}
          onPress={() => void answer(true)}
          testID="thread.proposal.approve"
        />
      </View>
    </Card>
  );
}

/**
 * A finish the agent scheduled (`pending_finish`): "Agent requested settle"
 * or archive, never shown as done, with Cancel (`threads.cancel_finish` for
 * that request id only, so a stale id can't cancel a replacement).
 */
export function PendingFinishCard({
  machineId,
  thread,
}: {
  readonly machineId: string;
  readonly thread: ThreadSummary;
}) {
  const actions = useThreadActions();
  const target = useTarget(machineId, thread);
  const [busy, setBusy] = useState(false);
  const finish = thread.pending_finish;
  const now = useNow();
  const label = pendingFinishLabel(thread);
  if (!finish || !label) return null;
  return (
    <Card testID="thread.finish">
      <AppText variant="body" weight="semibold">
        {label}
      </AppText>
      <AppText variant="footnote" tone="muted">
        It happens when the turn ends · requested {relativeTime(finish.requested_ms, now)}
      </AppText>
      <View style={styles.actions}>
        <Button
          label="Cancel"
          tone="neutral"
          busy={busy}
          disabled={busy || !target.online}
          onPress={() => {
            setBusy(true);
            void actions
              .run(target, { kind: "cancelFinish", requestId: finish.request_id })
              .finally(() => setBusy(false));
          }}
          testID="thread.finish.cancel"
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.sm, marginTop: SPACE.xs },
});
