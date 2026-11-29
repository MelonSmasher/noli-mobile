import type { UiCommand } from "@melonsmasher/noli-contracts";
import {
  pendingBackgroundWork,
  pendingWorkElapsed,
  progressAge,
  settlingStatus,
  STUCK_AFTER_MS,
} from "@melonsmasher/noli-presentation/timeline";
import { useContext, useEffect, useMemo, useReducer, useState } from "react";
import { StyleSheet, View } from "react-native";

import { StatusGlyph } from "../../../brand";
import { AppText } from "../../../ui/AppText";
import { SPACE } from "../../../ui/metrics";
import { makeStyles, useTheme } from "../../../ui/theme";
import { Touchable } from "../../../ui/Touchable";
import { cancelReason as jobCancelReason, useJobCancels } from "../../agents/useJobCancels";
import { canThread } from "../delivery";
import { ComposerButton, Dock, DockRow } from "../controls";
import { ComposerIcon } from "../icons";
import { elapsedClock, ElapsedVisible } from "./elapsed-clock";
import { ElapsedText } from "./ElapsedText";
import type { ComposerPort } from "../port";

const FINISH_LABEL: Record<string, string> = {
  settle: "Settle after completion",
  archive: "Archive after completion",
};

/**
 * Desktop `SettlingBanner.svelte`: why a finished turn's session is not
 * settled yet — background jobs, subagents, queued input — with per-job
 * Stop, Stop agent, and Mark done once nothing has progressed for
 * `STUCK_AFTER_MS`. Also an agent's pending finish request with Cancel
 * (`threads.cancel_finish`).
 */
export function SettlingBanner({ port }: { readonly port: ComposerPort }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { live, thread } = port;
  // Progress ages count from each live state's receipt, recorded by the data
  // layer (ThreadSlot.envelope). The status is read against the clock on every
  // render; the banner itself is woken only at the stuck deadline below, and
  // the elapsed texts tick on their own.
  const now = elapsedClock.now();
  const [, wakeAtDeadline] = useReducer((count: number) => count + 1, 0);
  const [deadlineKey] = useState(() => ({}));
  const visible = useContext(ElapsedVisible);
  // Collapsed by default, as desktop's SettlingBanner.svelte: expanded, a long
  // job list filled the phone's screen over the timeline.
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const activity = thread?.activity;
  const pending = port.childId === null ? pendingBackgroundWork(activity, live) : null;
  const status =
    port.childId !== null ||
    live?.work?.streaming ||
    (activity !== "waiting" &&
      ["running", "compacting", "retrying"].includes(live?.session?.activity ?? ""))
      ? null
      : settlingStatus(activity, live, now);
  const finish = port.childId === null ? (thread?.pending_finish ?? null) : null;
  // Job cancels are shared with the Session sheet and settle on the live work list.
  const jobWork = useMemo(
    () => ({
      bindingId: thread?.binding_id ?? null,
      live: port.sessionLive,
      report: live?.work ?? null,
    }),
    [port.sessionLive, live, thread?.binding_id],
  );
  const jobs = useJobCancels(port.jobCancels, jobWork, port.mutate);
  const jobRow = (id: string | null | undefined) =>
    id ? (jobs.rows.find((row) => row.id === id) ?? null) : null;
  const shown = pending !== null || status !== null;
  // Re-render once when the quiet period reaches STUCK_AFTER_MS (attention
  // and Mark done); past it, this render already read the stuck status.
  const quietNow = shown && live ? progressAge(live, now) : null;
  const untilStuck =
    quietNow === null || quietNow >= STUCK_AFTER_MS ? null : STUCK_AFTER_MS - quietNow;
  useEffect(() => {
    if (!visible || untilStuck === null) return;
    elapsedClock.wakeIn(deadlineKey, untilStuck, wakeAtDeadline);
    return () => elapsedClock.cancel(deadlineKey);
  });
  if (!shown && !finish) return null;

  const run = async (id: string, command: UiCommand) => {
    setBusy(id);
    setError("");
    try {
      const outcome = await port.mutate(command);
      if (outcome.state === "failed") setError(outcome.error.message);
      else if (outcome.state === "unresolved")
        setError("The machine did not confirm this. Check the conversation before trying again.");
    } finally {
      setBusy(null);
    }
  };
  const offline = !port.online;
  const canStop = canThread("interrupt", thread, live, port.online);
  const cancelReason = jobCancelReason(
    port.online,
    port.sessionLive,
    live?.agent_controls?.capabilities["work.cancel"],
  );
  const quietAge = live ? progressAge(live, now) : null;

  return (
    <Dock
      tone={status?.attention ? "warn" : "neutral"}
      accessibilityLabel="Pending activity"
      testID="composer.settling"
    >
      {finish ? (
        <DockRow
          actions={
            <ComposerButton
              label="Cancel"
              accessibilityLabel={`Cancel: ${FINISH_LABEL[finish.action] ?? "Finish after completion"}`}
              disabled={offline || busy !== null}
              busy={busy === "finish"}
              onPress={() =>
                void run("finish", {
                  command: "threads.cancel_finish",
                  thread_id: port.threadId,
                  request_id: finish.request_id,
                })
              }
              testID="composer.settling.cancelFinish"
            />
          }
        >
          <AppText variant="footnote" tone="text2">
            {FINISH_LABEL[finish.action] ?? "Finish after completion"}: the agent asked to close
            this thread when its work ends.
          </AppText>
        </DockRow>
      ) : null}
      {shown ? (
        <>
          <Touchable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            accessibilityLabel={`${pending?.title ?? "Pending activity"}${status?.attention ? ", needs attention" : ""}`}
            onPress={() => setExpanded(!expanded)}
            style={styles.summary}
            testID="composer.settling.toggle"
          >
            <ComposerIcon
              name={pending?.waiting ? "clock" : "pause"}
              color={colors.muted}
              size={15}
            />
            <AppText variant="label" weight="semibold" numberOfLines={1} style={styles.flex}>
              {pending?.title ?? "Pending activity"}
              {!pending && status ? `  ${status.summary}` : ""}
            </AppText>
            {(!expanded || !pending?.items.length) && quietAge !== null ? (
              <ElapsedText
                variant="caption"
                tone="muted"
                elapsed={(at) => progressAge(live!, at)}
                testID="composer.settling.quiet"
              >
                {(age) => `${pendingWorkElapsed(0, age ?? 0)} since progress`}
              </ElapsedText>
            ) : null}
            {status?.attention ? (
              <AppText variant="caption" tone="warn">
                Needs attention
              </AppText>
            ) : null}
            <ComposerIcon
              name={expanded ? "chevronUp" : "chevronDown"}
              color={colors.muted}
              size={12}
            />
          </Touchable>
          {expanded ? (
            <View style={styles.body}>
              <AppText variant="footnote" tone="text2">
                {pending?.explanation ?? status?.explanation}
              </AppText>
              {pending && status?.wait === "both" ? (
                <AppText variant="footnote" tone="text2">
                  OMP also has queued input for this session, which may start another turn.
                </AppText>
              ) : null}
              {status && (!pending || status.wait === "both") ? (
                <AppText variant="caption" tone="muted">
                  {status.summary}
                </AppText>
              ) : null}
              {live?.work?.hidden_queued ? (
                <AppText variant="footnote" tone="text2">
                  OMP reports queued input that isn’t shown as a message in this chat. Its contents
                  and source aren’t available here; it may start another turn.
                </AppText>
              ) : null}
              {pending?.items.map((item) => {
                const job = jobRow(item.jobId);
                return (
                  <DockRow
                    key={item.id}
                    actions={
                      item.jobId ? (
                        job?.job && job.cancellable ? (
                          <ComposerButton
                            label="Stop"
                            accessibilityLabel={`Stop ${item.label}`}
                            accessibilityHint={
                              cancelReason ?? "Stop only this job; the agent keeps its other work"
                            }
                            disabled={busy !== null || cancelReason !== null}
                            onPress={() => void jobs.cancel(job.job!)}
                            testID={`composer.settling.stop.${item.jobId}`}
                          />
                        ) : undefined
                      ) : item.agent ? (
                        <ComposerButton
                          label="Stop"
                          accessibilityLabel={`Stop subagent ${item.label}`}
                          accessibilityHint="Permanently stop only this subagent"
                          disabled={offline || busy !== null}
                          onPress={() =>
                            void run(item.id, {
                              command: "agents.kill",
                              thread_id: port.threadId,
                              agent_id: item.agent!.id,
                            })
                          }
                        />
                      ) : undefined
                    }
                  >
                    {job?.cancel ? (
                      <View style={styles.cancel} testID={`composer.settling.cancel.${item.jobId}`}>
                        <StatusGlyph kind={job.kind} label={job.text} />
                        <AppText variant="footnote" numberOfLines={2} style={styles.flex}>
                          {job.text}
                        </AppText>
                      </View>
                    ) : (
                      <AppText variant="footnote" numberOfLines={2}>
                        {item.label}
                      </AppText>
                    )}
                    {item.startedMs === null ? (
                      <AppText variant="caption" tone="muted">
                        {item.kind} · {pendingWorkElapsed(null, 0)} observed
                      </AppText>
                    ) : (
                      <ElapsedText
                        variant="caption"
                        tone="muted"
                        elapsed={() => Date.now() - item.startedMs!}
                      >
                        {(age) => `${item.kind} · ${pendingWorkElapsed(0, age ?? 0)}`}
                      </ElapsedText>
                    )}
                  </DockRow>
                );
              })}
              {pending?.items.length ? (
                <AppText variant="caption" tone="muted">
                  Stop beside a task stops only that task. Stop agent stops all of the agent&apos;s
                  work.
                </AppText>
              ) : null}
              {status?.attention ? (
                <AppText variant="caption" tone="muted">
                  No observed foreground progress for five minutes. Pending work may still be
                  active; this does not prove the agent is stuck.
                </AppText>
              ) : null}
              <View style={styles.actions}>
                <ComposerButton
                  label="Stop agent"
                  accessibilityLabel="Stop agent"
                  accessibilityHint="Stop all agent work"
                  disabled={!canStop || busy !== null}
                  onPress={() =>
                    void run("stop", { command: "turns.interrupt", thread_id: port.threadId })
                  }
                />
                {status?.stuck ? (
                  <ComposerButton
                    label="Mark done"
                    accessibilityLabel="Mark done"
                    accessibilityHint="Stop work and settle"
                    disabled={offline || busy !== null}
                    onPress={() =>
                      void run("settle", { command: "threads.settle", thread_id: port.threadId })
                    }
                  />
                ) : null}
              </View>
            </View>
          ) : null}
        </>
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
    summary: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, minHeight: 44 },
    flex: { flex: 1, minWidth: 0 },
    body: { gap: SPACE.xs },
    actions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.xs },
    cancel: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  }),
);
