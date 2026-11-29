import type {
  TaskAttemptHistory,
  TaskAttemptPage,
  TaskAttemptStatus,
  TaskProgressResponse,
  TaskPublication,
  WatchSummary,
} from "@melonsmasher/noli-contracts";
import { approvalText } from "@melonsmasher/noli-presentation/forge";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";

import { useInbox, useServer, useServers, type ServerEntry, type UiErrorLike } from "../../../data";
import { NotPairedState } from "../../../screens/NotPairedState";
import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { EmptyState } from "../../../ui/EmptyState";
import { ListRow } from "../../../ui/ListRow";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { failureOf, type Operated } from "../client";
import { useCachedRead, useTasksClient } from "../hooks";
import {
  attemptActions,
  attemptStatus,
  compensateLabel,
  pendingHandoffs,
  PHASE_LABEL,
  ROLE_LABEL,
} from "../model/attempts";
import { WATCH_STATUS, watchControls } from "../model/ci";
import { tasksAvailable } from "../model/project";
import { continueRequest } from "../model/start";
import { reference, type Status } from "../model/wording";
import type { AttemptParams } from "../routes";
import {
  ErrorNotice,
  Panel,
  StatusRow,
  TasksList,
  TasksScroll,
  type TasksPart,
  type TasksRow,
  type TasksSection,
} from "../ui";

interface AttemptRead {
  readonly status: TaskAttemptStatus;
  readonly history: TaskAttemptHistory | null;
}

/**
 * One task attempt on the machine that owns it: where it is, its watches
 * and upstream updates, and the lifecycle actions desktop offers (stop,
 * resume, remove unused, continue, record a handoff, observe review
 * acceptance). Read anywhere else, it says so and routes to its owner.
 */
export function AttemptScreen({ route }: StaticScreenProps<AttemptParams>) {
  const { machine, attempt } = route.params;
  const server = useServer(machine);
  if (!server) {
    return (
      <TasksScroll centred testID="taskAttempt.screen">
        <NotPairedState machine={machine} subject="this attempt" testID="taskAttempt.unavailable" />
      </TasksScroll>
    );
  }
  if (!tasksAvailable(server.features)) {
    return (
      <TasksScroll centred testID="taskAttempt.screen">
        <EmptyState
          title="Tasks isn't available"
          detail={`Connect ${server.label} with a Noli that offers Tasks.`}
          testID="taskAttempt.unsupported"
        />
      </TasksScroll>
    );
  }
  return <Attempt server={server} attemptId={attempt} />;
}

function Attempt({
  server,
  attemptId,
}: {
  readonly server: ServerEntry;
  readonly attemptId: string;
}) {
  const client = useTasksClient();
  const navigation = useNavigation();
  const servers = useServers();
  const machineId = server.machineId;
  const read = useCachedRead<AttemptRead>(
    machineId,
    `tasks/attempt/${attemptId}`,
    async () => {
      const status = await client.read(machineId, {
        command: "tasks.attempt_status",
        attempt_id: attemptId,
      });
      if (status.endpoint.server_id !== server.serverId) return { status, history: null };
      const issue = status.endpoint.association.issue;
      const context = await client.read(machineId, {
        command: "forge",
        request: {
          op: "cache_context",
          repository: { origin: issue.origin, id: issue.repository },
        },
      });
      if (context.op !== "cache_context") throw new Error("No forge account answer.");
      let before: string | null = null;
      // The attempt's page of its issue's history; newest first, a few pages at most.
      for (let pages = 0; pages < 5; pages++) {
        const page: TaskAttemptPage = await client.read(machineId, {
          command: "tasks.attempt_history",
          request: { issue: { ...issue, account: context.result.account }, before },
        });
        const found = page.attempts.find(
          (entry) => entry.attempt.association.attempt_id === attemptId,
        );
        if (found) return { status, history: found };
        if (!page.next) break;
        before = page.next;
      }
      return { status, history: null };
    },
    { online: server.online },
  );
  const value = read.value;
  if (!value) {
    return (
      <TasksScroll
        centred
        refreshing={read.loading}
        onRefresh={server.online ? read.refresh : undefined}
        testID="taskAttempt.screen"
      >
        <EmptyState
          title={server.online ? "Reading the attempt" : `${server.label} is offline`}
          detail={
            server.online
              ? `Asking ${server.label} where this attempt is.`
              : "Nothing about this attempt is saved on this phone."
          }
          testID="taskAttempt.loading"
        />
        <ErrorNotice error={read.error} testID="taskAttempt.error" />
      </TasksScroll>
    );
  }
  const owner = value.status.endpoint;
  if (owner.server_id !== server.serverId) {
    const owning = servers.find((entry) => entry.serverId === owner.server_id) ?? null;
    return (
      <TasksScroll centred testID="taskAttempt.screen">
        <EmptyState
          title="Read this attempt on its owning machine"
          detail={
            owning
              ? `${owning.label} runs this attempt. Its status and actions live there.`
              : "Another machine runs this attempt, and this phone isn't paired with it."
          }
          {...(owning
            ? {
                action: {
                  label: `Open on ${owning.label}`,
                  onPress: () =>
                    navigation.navigate("TaskAttempt", {
                      machine: owning.machineId,
                      project: owner.association.project_id,
                      attempt: attemptId,
                    }),
                  testID: "taskAttempt.owner",
                },
              }
            : {})}
          testID="taskAttempt.elsewhere"
        />
      </TasksScroll>
    );
  }
  return (
    <AttemptBody
      server={server}
      attemptId={attemptId}
      read={value}
      refresh={read.refresh}
      loading={read.loading}
      live={read.live}
    />
  );
}

function AttemptBody({
  server,
  attemptId,
  read,
  refresh,
  loading,
  live,
}: {
  readonly server: ServerEntry;
  readonly attemptId: string;
  readonly read: AttemptRead;
  readonly refresh: () => void;
  readonly loading: boolean;
  readonly live: boolean;
}) {
  const client = useTasksClient();
  const navigation = useNavigation();
  const machineId = server.machineId;
  const history = read.history;
  const association = read.status.endpoint.association;
  const [confirm, setConfirm] = useState<"stop" | "compensate" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const online = server.online;
  const attempt = history?.attempt ?? null;
  const progress = useProgress(server, history && attempt?.thread_created ? history : null);
  const watches = useWatches(server, attempt?.thread_created ? association.thread_id : null);

  const run: Run = async (work, after) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const outcome = await work();
      if (outcome.state === "failed") setError(outcome.error);
      if (outcome.state === "unresolved") {
        setNotice(
          "The connection dropped before the machine answered. Pull to see where the attempt is; nothing was resent.",
        );
      }
      after?.(outcome);
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setBusy(false);
      setConfirm(null);
      refresh();
    }
  };
  const handoffs = useHandoffs(history, server, busy, run);
  const acceptance = useAcceptance(
    server,
    history?.admission.state === "active" ? history : null,
    busy,
    run,
  );

  const status: Status = history
    ? attemptStatus(history)
    : { kind: "unknown", label: read.status.admission.state.replaceAll("_", " ") };
  const actions = history ? attemptActions(history) : [];

  const stop = () =>
    run(() =>
      client.operate(machineId, {
        command: "tasks.attempt_stop",
        request: { attempt_id: attemptId, expected_revision: read.status.admission.revision },
      }),
    );
  const resume = () =>
    run(
      () =>
        client.operate(machineId, {
          command: "tasks.resume",
          project_id: association.project_id,
          attempt_id: attemptId,
        }),
      (outcome) => {
        if (outcome.state === "done" && outcome.result?.thread_created) {
          navigation.navigate("Thread", { machine: machineId, thread: association.thread_id });
        }
      },
    );
  const compensate = () =>
    run(() =>
      client.operate(machineId, {
        command: "tasks.compensate",
        project_id: association.project_id,
        attempt_id: attemptId,
      }),
    );
  const continueAttempt = () => {
    if (!history) return;
    void run(
      () =>
        client.operate(machineId, {
          command: "tasks.continue",
          request: continueRequest(history, server.serverId!, globalThis.crypto.randomUUID()),
        }),
      (outcome) => {
        if (outcome.state !== "done" || !outcome.result) return;
        const result = outcome.result;
        if (result.peer_error)
          setNotice(`The new attempt started. Its link back is pending: ${result.peer_error}`);
        navigation.navigate("TaskAttempt", {
          machine: machineId,
          project: association.project_id,
          attempt: result.attempt.association.attempt_id,
        });
      },
    );
  };

  const summary: TasksRow[] = [
    {
      key: "status",
      render: () => (
        <StatusRow
          label={`${ROLE_LABEL[read.status.admission.role]} on ${server.label}`}
          status={status}
          testID="taskAttempt.status"
        />
      ),
    },
  ];
  if (attempt) {
    summary.push(
      {
        key: "branch",
        render: () => <ListRow label="Branch" detail={attempt.branch} detailMono />,
      },
      {
        key: "started",
        render: () => (
          <ListRow label="Started" detail={new Date(attempt.created_ms).toLocaleString()} />
        ),
      },
    );
    if (attempt.phase !== "active") {
      summary.push({
        key: "phase",
        render: () => <ListRow label="Creation step" detail={PHASE_LABEL[attempt.phase]} />,
      });
    }
    if (attempt.thread_created) {
      summary.push({
        key: "thread",
        render: () => (
          <ListRow
            label="Open its thread"
            onPress={() =>
              navigation.navigate("Thread", { machine: machineId, thread: association.thread_id })
            }
            testID="taskAttempt.thread"
          />
        ),
      });
    }
  }

  const noticed =
    !live ||
    Boolean(attempt?.blocked_reason) ||
    (history?.snapshot != null && history.snapshot.availability !== "available") ||
    !online ||
    error !== null ||
    notice !== null;

  return (
    <TasksList
      refreshing={loading || busy}
      onRefresh={
        online
          ? () => {
              // Pull to refresh reads the attempt and every section under it again.
              refresh();
              progress.refresh();
              watches.refresh();
            }
          : undefined
      }
      parts={[
        {
          key: "summary",
          title: reference(association.issue),
          testID: "taskAttempt.summary",
          rows: summary,
        },
        noticed && {
          key: "notices",
          render: () => (
            <View style={{ gap: SPACE.lg }}>
              {!live ? (
                <AppText variant="caption" tone="muted">
                  Saved on this phone; pull to read it again.
                </AppText>
              ) : null}
              {attempt?.blocked_reason ? (
                <Notice tone="bad" title="Blocked" detail={attempt.blocked_reason} />
              ) : null}
              {history?.snapshot && history.snapshot.availability !== "available" ? (
                <Notice
                  tone="warn"
                  title="Upstream issue"
                  detail={history.snapshot.availability.replaceAll("_", " ")}
                />
              ) : null}
              {!online ? (
                <Notice
                  tone="warn"
                  title={`${server.label} is offline`}
                  detail="Attempt actions need the machine online. Nothing is queued."
                />
              ) : null}
              <ErrorNotice error={error} title="The machine refused" testID="taskAttempt.error" />
              {notice ? (
                <Notice
                  tone="warn"
                  title="Check the attempt"
                  detail={notice}
                  testID="taskAttempt.notice"
                />
              ) : null}
            </View>
          ),
        },
        history && {
          key: "actions",
          render: () => (
            <Panel title="Actions" testID="taskAttempt.actions">
              {actions.includes("stop") && confirm !== "stop" ? (
                <Button
                  label="Stop attempt"
                  tone="neutral"
                  disabled={!online || busy}
                  onPress={() => setConfirm("stop")}
                  testID="taskAttempt.stop"
                />
              ) : null}
              {confirm === "stop" ? (
                <>
                  <AppText variant="footnote">
                    {
                      "Stop this attempt's running process? Its history and worktree are kept. A stopped attempt never restarts."
                    }
                  </AppText>
                  <Button
                    label="Stop attempt"
                    disabled={!online || busy}
                    onPress={() => void stop()}
                    testID="taskAttempt.stop.confirm"
                  />
                  <Button label="Keep running" tone="neutral" onPress={() => setConfirm(null)} />
                </>
              ) : null}
              {actions.includes("resume") ? (
                <Button
                  label="Resume creating it"
                  tone="neutral"
                  disabled={!online || busy}
                  onPress={() => void resume()}
                  testID="taskAttempt.resume"
                />
              ) : null}
              {actions.includes("compensate") && confirm !== "compensate" ? (
                <Button
                  label={compensateLabel(history)}
                  tone="neutral"
                  disabled={!online || busy}
                  onPress={() => setConfirm("compensate")}
                  testID="taskAttempt.compensate"
                />
              ) : null}
              {confirm === "compensate" ? (
                <>
                  <AppText variant="footnote">
                    Remove only the unused resources made for this attempt? Its history and anything
                    it used are kept.
                  </AppText>
                  <Button
                    label={compensateLabel(history)}
                    disabled={!online || busy}
                    onPress={() => void compensate()}
                    testID="taskAttempt.compensate.confirm"
                  />
                  <Button label="Keep" tone="neutral" onPress={() => setConfirm(null)} />
                </>
              ) : null}
              {actions.includes("continue") ? (
                <>
                  <AppText variant="footnote" tone="muted">
                    Stopped attempts never restart. Continue starts a new attempt linked to this
                    one, from the same branch; no transcript is copied.
                  </AppText>
                  <Button
                    label="Continue in a new attempt"
                    disabled={!online || busy}
                    onPress={continueAttempt}
                    testID="taskAttempt.continue"
                  />
                </>
              ) : null}
              {attempt?.thread_created ? (
                <Button
                  label="Open a review from its changes"
                  tone="neutral"
                  onPress={() =>
                    navigation.navigate("Changes", {
                      machine: machineId,
                      thread: association.thread_id,
                    })
                  }
                  testID="taskAttempt.review"
                />
              ) : null}
              {!actions.length && !attempt?.thread_created ? (
                <AppText variant="footnote" tone="muted">
                  Nothing to do for this attempt.
                </AppText>
              ) : null}
            </Panel>
          ),
        },
        handoffs,
        acceptance,
        progress.section,
        ...watches.parts,
      ]}
      testID="taskAttempt.screen"
    />
  );
}

type Run = <R>(
  work: () => Promise<Operated<R>>,
  after?: (outcome: Operated<R>) => void,
) => Promise<void>;

/** Handoffs into or out of this attempt; an unrecorded incoming link can be recorded. */
function useHandoffs(
  history: TaskAttemptHistory | null,
  server: ServerEntry,
  busy: boolean,
  run: Run,
): TasksSection | null {
  const client = useTasksClient();
  if (!history?.handoffs.length) return null;
  const pending = new Set(pendingHandoffs(history).map((delivery) => delivery.handoff.handoff_id));
  const rows: TasksRow[] = history.handoffs.map((delivery) => ({
    key: delivery.handoff.handoff_id,
    render: () => {
      const incoming =
        delivery.handoff.destination.association.attempt_id ===
        history.attempt.association.attempt_id;
      const recorded = delivery.peer_recorded;
      return (
        <StatusRow
          label={incoming ? "Continued from another attempt" : "Continued in another attempt"}
          status={
            recorded
              ? { kind: "done", label: "Linked on both machines" }
              : { kind: "waiting", label: "Link not recorded yet" }
          }
          description={
            delivery.handoff.source_stop_revision == null
              ? "The source's stop wasn't confirmed; it may still be running."
              : undefined
          }
          {...(pending.has(delivery.handoff.handoff_id) && server.online && !busy
            ? {
                onPress: () =>
                  void run(() =>
                    client.operate(server.machineId, {
                      command: "tasks.handoff",
                      request: {
                        handoff_id: delivery.handoff.handoff_id,
                        source_machine_id: delivery.peer_machine_id,
                        source_attempt_id: delivery.handoff.source.association.attempt_id,
                        destination_attempt_id: delivery.handoff.destination.association.attempt_id,
                        context: delivery.handoff.context,
                      },
                    }),
                  ),
              }
            : {})}
          testID={`taskAttempt.handoff.${delivery.handoff.handoff_id}`}
        />
      );
    },
  }));
  if (pending.size) {
    rows.push({
      key: "hint",
      render: () => <ListRow label="Tap a link waiting to be recorded to record it" />,
    });
  }
  return { key: "handoffs", title: "Linked attempts", testID: "taskAttempt.handoffs", rows };
}

/** Record that a linked review accepted this attempt's work (`tasks.acceptance_observe`). */
function useAcceptance(
  server: ServerEntry,
  history: TaskAttemptHistory | null,
  busy: boolean,
  run: Run,
): TasksSection | null {
  const client = useTasksClient();
  const inbox = useInbox(server.machineId, { enabled: false });
  if (!history) return null;
  const threadId = history.attempt.association.thread_id;
  const changes = inbox.threads.find((thread) => thread.id === threadId)?.changes ?? [];
  const evidence = history.acceptance;
  if (!changes.length && !evidence) return null;
  const rows: TasksRow[] = [];
  if (evidence) {
    rows.push({
      key: "evidence",
      render: () => (
        <StatusRow
          label={`Accepted in ${reference(evidence.review)}`}
          status={{
            kind: "done",
            label: `${evidence.commits.length} commits, ${evidence.ci_runs.length} CI runs observed`,
          }}
        />
      ),
    });
  }
  for (const change of changes) {
    rows.push({
      key: String(change.number),
      render: () => (
        <ListRow
          label={`Record acceptance from ${change.forge === "gitlab" ? "!" : "#"}${change.number}`}
          description={approvalText(change.title)}
          disabled={!server.online || busy}
          onPress={() =>
            void run(async () => {
              const resolved = await client.read(server.machineId, {
                command: "forge.resources",
                thread_id: threadId,
                request: { action: "resolve_review", number: String(change.number) },
              });
              return client.operate(server.machineId, {
                command: "tasks.acceptance_observe",
                request: {
                  attempt_id: history.attempt.association.attempt_id,
                  review: resolved.snapshot.resource.handle,
                },
              });
            })
          }
          testID={`taskAttempt.accept.${change.number}`}
        />
      ),
    });
  }
  return { key: "acceptance", title: "Review acceptance", testID: "taskAttempt.acceptance", rows };
}

const PUBLICATION: Readonly<Record<TaskPublication["status"], Status>> = {
  off: { kind: "stopped", label: "Off" },
  unchanged: { kind: "done", label: "Up to date" },
  awaiting_approval: { kind: "waiting", label: "Waiting for approval" },
  denied: { kind: "stopped", label: "Denied" },
  pending: { kind: "running", label: "Posting" },
  published: { kind: "done", label: "Posted" },
  reconciliation_required: { kind: "unknown", label: "May have posted" },
  conflict: { kind: "failed", label: "Couldn't post" },
};

/**
 * Upstream progress and outcome comments (`task.progress` status; the
 * policy is set on desktop), for an attempt whose thread exists.
 */
function useProgress(
  server: ServerEntry,
  history: TaskAttemptHistory | null,
): { readonly section: TasksSection | null; refresh(): void } {
  const client = useTasksClient();
  const association = history?.attempt.association ?? null;
  const read = (kind: "progress" | "outcome") => () =>
    client.read(server.machineId, {
      command: "task.progress",
      thread_id: association!.thread_id,
      request: { type: "status", attempt_id: association!.attempt_id, kind },
    });
  const progress = useCachedRead<TaskProgressResponse>(
    server.machineId,
    association ? `tasks/progress/${association.attempt_id}` : null,
    read("progress"),
    { online: server.online, persist: false },
  );
  const outcome = useCachedRead<TaskProgressResponse>(
    server.machineId,
    association ? `tasks/outcome/${association.attempt_id}` : null,
    read("outcome"),
    { online: server.online, persist: false },
  );
  const refresh = () => {
    progress.refresh();
    outcome.refresh();
  };
  if (!association) return { section: null, refresh };
  const row = (key: string, label: string, value: TaskProgressResponse | null): TasksRow => ({
    key,
    render: () => {
      const publication = value?.type === "status" ? (value.publication ?? null) : null;
      return (
        <StatusRow
          label={label}
          status={
            publication
              ? PUBLICATION[publication.status]
              : { kind: "stopped", label: "Nothing posted yet" }
          }
          testID={`taskAttempt.progress.${key}`}
        />
      );
    },
  });
  const failure = progress.error ?? outcome.error;
  return {
    section: {
      key: "progress",
      title: "Updates on the issue",
      testID: "taskAttempt.progress",
      rows: [
        row("progress", "Progress comment", progress.value),
        row("outcome", "Outcome comment", outcome.value),
        ...(failure ? [{ key: "error", render: () => <ErrorNotice error={failure} /> }] : []),
      ],
    },
    refresh,
  };
}

/** The thread's watches (issue, CI, review) with Pause, Resume and Stop. */
function useWatches(
  server: ServerEntry,
  threadId: string | null,
): { readonly parts: readonly TasksPart[]; refresh(): void } {
  const client = useTasksClient();
  const focused = useIsFocused();
  const watches = useCachedRead<WatchSummary[]>(
    server.machineId,
    threadId ? `tasks/watches/${threadId}` : null,
    () => client.read(server.machineId, { command: "tasks.watches", thread_id: threadId! }),
    { online: server.online && focused, persist: false },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const refresh = watches.refresh;
  if (!threadId) return { parts: [], refresh };
  const control = async (watchId: string, action: "pause" | "resume" | "stop") => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await client.operate(server.machineId, {
        command: "tasks.watch_control",
        thread_id: threadId,
        watch_id: watchId,
        action,
      });
      if (outcome.state === "failed") setError(outcome.error);
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setBusy(false);
      watches.refresh();
    }
  };
  if (!watches.value?.length) {
    const failure = watches.error;
    return {
      parts: failure
        ? [{ key: "watches.error", render: () => <ErrorNotice error={failure} /> }]
        : [],
      refresh,
    };
  }
  const target = (watch: WatchSummary) =>
    watch.target.kind === "attempt"
      ? "This attempt"
      : watch.target.kind === "backlog"
        ? "The backlog"
        : watch.target.kind === "git_ref"
          ? `CI of ${watch.target.git_ref}`
          : `${watch.target.kind === "ci" ? "CI of " : ""}${reference(watch.target.handle)}`;
  const rows: TasksRow[] = watches.value.map((watch) => ({
    key: watch.id,
    render: () => (
      <View>
        <StatusRow
          label={target(watch)}
          status={WATCH_STATUS[watch.state]}
          testID={`taskAttempt.watch.${watch.id}`}
        />
        <View
          style={{
            flexDirection: "row",
            gap: SPACE.xs,
            paddingHorizontal: SPACE.md,
            paddingBottom: SPACE.sm,
          }}
        >
          {watchControls(watch.state).map((action) => (
            <Button
              key={action}
              label={
                action === "pause" ? "Pause" : action === "resume" ? "Resume" : "Stop watching"
              }
              tone="neutral"
              disabled={!server.online || busy}
              onPress={() => void control(watch.id, action)}
              testID={`taskAttempt.watch.${watch.id}.${action}`}
            />
          ))}
        </View>
      </View>
    ),
  }));
  if (error) rows.push({ key: "error", render: () => <ErrorNotice error={error} /> });
  return {
    parts: [{ key: "watches", title: "Watching", testID: "taskAttempt.watches", rows }],
    refresh,
  };
}
