import type {
  ForgeApprovalInputPage,
  ForgeIssuesResponse,
  ForgeReviewsResponse,
  TaskDispatcherSnapshot,
} from "@melonsmasher/noli-contracts";
import { approvalSubjectKey } from "@melonsmasher/noli-presentation/forge";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useInbox, type UiErrorLike } from "../../../data";
import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { ContextMenu } from "../../../ui/ContextMenu";
import { ListRow } from "../../../ui/ListRow";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { Pill } from "../../../ui/Pill";
import { SearchField } from "../../../ui/SearchField";
import { ProjectIcon } from "../../projects/ProjectIcon";
import { usePendingApprovals } from "../approvals-hooks";
import { failureOf } from "../client";
import {
  useCachedRead,
  useNow,
  useProjectSession,
  useTasksClient,
  type ReadySession,
} from "../hooks";
import { requesterText, subjectMatches } from "../model/approvals";
import { DISPATCH_STATUS } from "../model/attempts";
import { issueLimitNotice, issueQuery, nextIssuePage, type IssueState } from "../model/issues";
import { repositoryTarget } from "../model/proposals";
import { approvalStatus, reference } from "../model/wording";
import { handleNumber, type ProjectParams } from "../routes";
import {
  ErrorNotice,
  Freshness,
  Panel,
  SessionGate,
  StatusRow,
  TasksList,
  TextArea,
  type TasksBlock,
  type TasksPart,
  type TasksRow,
  type TasksSection,
} from "../ui";
import { usePrepare } from "../usePrepare";

/** The issue list's state filter, a chip menu as T3's pull request list has (`ListFilterMenu`). */
const ISSUE_STATES: readonly { readonly value: IssueState; readonly label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

/**
 * A project's Tasks: approvals waiting on it, the
 * automatic dispatcher, issues and open reviews. Reached from the thread
 * capsule, Home's approval banner (through the queue) and Settings → Tasks.
 */
export function TasksScreen({ route }: StaticScreenProps<ProjectParams>) {
  const { machine, project } = route.params;
  const session = useProjectSession(machine, project);
  return (
    <SessionGate
      machine={machine}
      session={session}
      subject={`${project}'s tasks`}
      testID="tasks.screen"
    >
      {(ready) => <ProjectTasks session={ready} />}
    </SessionGate>
  );
}

function ProjectTasks({ session }: { readonly session: ReadySession }) {
  const machineId = session.server.machineId;
  const client = useTasksClient();
  const navigation = useNavigation();
  const [state, setState] = useState<IssueState>("open");
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState(1);
  const provider = session.repository.id.provider;
  // Searching reads once the text has been still for a moment, not per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setApplied(search);
      setPage(1);
    }, 600);
    return () => clearTimeout(timer);
  }, [search]);
  const query = useMemo(() => issueQuery(provider, state, applied), [provider, state, applied]);
  const ownerKey = JSON.stringify(session.owner);
  const issues = useCachedRead<ForgeIssuesResponse>(
    machineId,
    `tasks/issues/${ownerKey}/${JSON.stringify(query)}/${page}`,
    () =>
      client.read(machineId, {
        command: "forge.issues",
        owner: session.owner,
        request: { offline: false, read: { action: "list", query, page } },
      }),
    { online: session.online },
  );
  const reviews = useCachedRead<ForgeReviewsResponse>(
    machineId,
    `tasks/reviews/${ownerKey}`,
    () =>
      client.read(machineId, {
        command: "forge.reviews",
        owner: session.owner,
        request: {
          offline: false,
          read: { op: "discover", query: { action: "list", page: 1, state: "open" } },
        },
      }),
    { online: session.online },
  );
  const approvals = useProjectApprovals(session);
  const dispatcher = useDispatcher(session);
  const newIssue = useNewIssue(session);
  const refreshing = issues.loading || reviews.loading;
  const refresh = () => {
    issues.refresh();
    reviews.refresh();
  };
  const list =
    issues.value?.snapshot.data.type === "list" ? issues.value.snapshot.data.value : null;
  const next = list ? nextIssuePage(list) : null;
  const limit = list ? issueLimitNotice(page, list) : null;
  const discovery =
    reviews.value?.snapshot.data.kind === "discovery" ? reviews.value.snapshot.data.data : null;
  const reviewList = discovery?.kind === "list" ? discovery.data : null;

  return (
    <TasksList
      refreshing={refreshing}
      onRefresh={session.online ? refresh : undefined}
      header={
        <>
          <View style={{ gap: SPACE.xxs }}>
            <View style={styles.projectTitle}>
              <ProjectIcon
                machineId={session.server.machineId}
                project={session.project}
                testID="tasks.projectIcon"
              />
              <AppText
                variant="headline"
                weight="heavy"
                accessibilityRole="header"
                style={styles.projectName}
              >
                {session.project.name}
              </AppText>
            </View>
            <AppText variant="footnote" tone="muted" selectable>
              {`${session.identity.host}/${session.identity.path} · ${session.server.label}`}
            </AppText>
            <Freshness
              live={issues.live}
              savedMs={issues.savedMs}
              forge={issues.value?.snapshot.freshness}
              testID="tasks.freshness"
            />
          </View>
          {!session.online ? (
            <Notice
              tone="warn"
              title={`${session.server.label} is offline`}
              detail="Showing what this phone saved. Writes and approvals wait for you to reconnect; nothing is queued."
              testID="tasks.offline"
            />
          ) : null}
        </>
      }
      parts={[
        approvals,
        ...dispatcher,
        {
          key: "issues",
          title: "Issues",
          testID: "tasks.issues",
          rows: [
            {
              key: "filters",
              render: () => (
                <View style={{ padding: SPACE.md, gap: SPACE.sm }}>
                  <SearchField
                    value={search}
                    onChangeText={setSearch}
                    placeholder={
                      provider === "github" ? "Search or GitHub qualifiers" : "Search issues"
                    }
                    accessibilityLabel="Search issues"
                    busy={issues.loading}
                    testID="tasks.search"
                  />
                  <View style={styles.filters}>
                    <ContextMenu
                      trigger="press"
                      title="Filter by state"
                      items={ISSUE_STATES.map(({ value, label }) => ({
                        id: value,
                        title: label,
                        checked: value === state,
                      }))}
                      onSelect={(value) => {
                        setState(value);
                        setPage(1);
                      }}
                      testID="tasks.stateMenu"
                    >
                      {(open) => (
                        <Pill
                          label={`${ISSUE_STATES.find((item) => item.value === state)!.label} ▾`}
                          tone={state === "open" ? "neutral" : "accent"}
                          onPress={open}
                          accessibilityLabel={`Issue state: ${ISSUE_STATES.find((item) => item.value === state)!.label}`}
                          testID="tasks.state"
                        />
                      )}
                    </ContextMenu>
                  </View>
                </View>
              ),
            },
            ...(list?.items ?? []).map((issue) => ({
              key: JSON.stringify(issue.handle.resource),
              render: () => (
                <ListRow
                  label={issue.title}
                  description={[
                    `#${handleNumber(issue.handle)}`,
                    issue.state === "closed" ? "closed" : null,
                    issue.labels.length ? issue.labels.join(", ") : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={() =>
                    navigation.navigate("TaskIssue", {
                      machine: machineId,
                      project: session.project.id,
                      number: handleNumber(issue.handle),
                      handle: JSON.stringify(issue.handle),
                    })
                  }
                  testID={`tasks.issue.${handleNumber(issue.handle)}`}
                />
              ),
            })),
            ...(list && !list.items.length
              ? [
                  {
                    key: "none",
                    render: () => (
                      <ListRow
                        label="No issues match"
                        description="Change the state or the search."
                      />
                    ),
                  },
                ]
              : []),
          ],
        },
        limit
          ? {
              key: "limit",
              render: () => (
                <Notice
                  tone="info"
                  title="Page limit reached"
                  detail={limit}
                  testID="tasks.limit"
                />
              ),
            }
          : null,
        issues.error
          ? {
              key: "issues.error",
              render: () => <ErrorNotice error={issues.error} testID="tasks.issues.error" />,
            }
          : null,
        list && (page > 1 || next)
          ? {
              key: "pages",
              render: () => (
                <View
                  style={{ flexDirection: "row", gap: SPACE.sm, justifyContent: "space-between" }}
                >
                  <Button
                    label="Previous page"
                    tone="neutral"
                    disabled={page <= 1 || issues.loading}
                    onPress={() => setPage(page - 1)}
                    testID="tasks.previous"
                  />
                  <AppText
                    variant="footnote"
                    tone="muted"
                    testID="tasks.page"
                  >{`Page ${page}`}</AppText>
                  <Button
                    label="Next page"
                    tone="neutral"
                    disabled={!next || issues.loading}
                    onPress={() => next && setPage(next)}
                    testID="tasks.next"
                  />
                </View>
              ),
            }
          : null,
        newIssue,
        {
          key: "reviews",
          title: "Open reviews",
          testID: "tasks.reviews",
          rows: [
            ...(reviewList?.items ?? []).map((review) => ({
              key: JSON.stringify(review.handle.resource),
              render: () => (
                <ListRow
                  label={review.title}
                  description={`${reference(review.handle)} · ${review.source_branch} → ${review.target_branch}${review.draft ? " · draft" : ""}`}
                  onPress={() =>
                    navigation.navigate("TaskReview", {
                      machine: machineId,
                      project: session.project.id,
                      number: handleNumber(review.handle),
                      handle: JSON.stringify(review.handle),
                    })
                  }
                  testID={`tasks.review.${handleNumber(review.handle)}`}
                />
              ),
            })),
            ...(reviewList && !reviewList.items.length
              ? [{ key: "none", render: () => <ListRow label="No open reviews" /> }]
              : []),
          ],
        },
        reviews.error
          ? {
              key: "reviews.error",
              render: () => <ErrorNotice error={reviews.error} testID="tasks.reviews.error" />,
            }
          : null,
        {
          key: "board",
          rows: [
            {
              key: "board",
              render: () => (
                <ListRow
                  label="Board"
                  description="GitHub Projects or GitLab issue boards"
                  onPress={() =>
                    navigation.navigate("TaskBoard", {
                      machine: machineId,
                      project: session.project.id,
                    })
                  }
                  testID="tasks.board"
                />
              ),
            },
          ],
        },
      ]}
      testID="tasks.screen"
    />
  );
}

/**
 * Approvals waiting on this project's repository or its threads, and the
 * repository's history, whose fetched pages are rows of the list.
 */
function useProjectApprovals(session: ReadySession): TasksSection {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const client = useTasksClient();
  const inbox = useInbox(session.server.machineId, { enabled: false });
  const threads = useMemo(
    () =>
      new Set(
        inbox.threads
          .filter((thread) => thread.project_id === session.project.id)
          .map((thread) => thread.id),
      ),
    [inbox.threads, session.project.id],
  );
  const key = approvalSubjectKey(session.subject);
  const pending = usePendingApprovals({ enabled: focused }).filter(
    (entry) =>
      entry.machineId === session.server.machineId && subjectMatches(entry.subject, key, threads),
  );
  const [history, setHistory] = useState<ForgeApprovalInputPage | null>(null);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const [loading, setLoading] = useState(false);
  const now = useNow();
  const loadHistory = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await client.read(session.server.machineId, {
        command: "forge.approvals",
        subject: session.subject,
        request: { op: "history", cursor: history?.next ?? null },
      });
      if (result.op !== "history") throw new Error("The machine didn't return approval history.");
      setHistory((prior) => ({
        inputs: [...(prior?.inputs ?? []), ...result.data.inputs],
        next: result.data.next ?? null,
      }));
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setLoading(false);
    }
  };
  const open = (operation: string, subject: unknown) =>
    navigation.navigate("ForgeApproval", {
      machine: session.server.machineId,
      operation,
      subject: JSON.stringify(subject),
    });
  const rows: TasksRow[] = pending.map((entry) => ({
    key: entry.view.operation.identity.operation_id,
    render: () => (
      <StatusRow
        label={approvalStatus(entry.view, now).label}
        status={approvalStatus(entry.view, now)}
        description={requesterText(entry.view)}
        onPress={() => open(entry.view.operation.identity.operation_id, entry.subject)}
        testID={`tasks.approval.${entry.view.operation.identity.operation_id}`}
      />
    ),
  }));
  if (!pending.length) {
    rows.push({ key: "none", render: () => <ListRow label="Nothing waiting for approval" /> });
  }
  for (const input of history?.inputs ?? []) {
    const body = input.body;
    if (body.kind !== "input" || body.prompt.kind !== "forge_approval") continue;
    const view = body.prompt.approval;
    rows.push({
      key: `history:${body.request_id}`,
      render: () => {
        const status = approvalStatus(view, now);
        return (
          <StatusRow
            label={status.label}
            status={status}
            description={new Date(input.created_ms).toLocaleString()}
            onPress={() => open(view.operation.identity.operation_id, input.subject)}
          />
        );
      },
    });
  }
  if (!history || history.next) {
    rows.push({
      key: "more",
      render: () => (
        <ListRow
          label={history ? "Older approvals" : "Approval history"}
          disabled={!session.online || loading}
          onPress={() => void loadHistory()}
          testID="tasks.approvals.history"
        />
      ),
    });
  }
  if (error) rows.push({ key: "error", render: () => <ErrorNotice error={error} /> });
  return { key: "approvals", title: "Forge approvals", testID: "tasks.approvals", rows };
}

/**
 * The automatic dispatcher's status with Stop and Resume (desktop
 * `TaskDispatcherStatus`). Resume sends the epoch last read; a changed
 * epoch is shown, never retried. Its policy is set on desktop.
 */
function useDispatcher(session: ReadySession): TasksPart[] {
  const client = useTasksClient();
  const machineId = session.server.machineId;
  const snapshot = useCachedRead<TaskDispatcherSnapshot>(
    machineId,
    `tasks/dispatcher/${session.project.id}`,
    () => client.read(machineId, { command: "tasks.dispatcher", project_id: session.project.id }),
    { online: session.online },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const [changed, setChanged] = useState(false);
  const value = snapshot.value;
  if (!value) {
    return snapshot.error
      ? [
          {
            key: "dispatcher.error",
            render: () => (
              <ErrorNotice error={snapshot.error} title="Couldn't read the dispatcher" />
            ),
          },
        ]
      : [];
  }
  const act = async (action: "stop" | "resume") => {
    setBusy(true);
    setError(null);
    setChanged(false);
    try {
      const outcome =
        action === "stop"
          ? await client.operate(machineId, {
              command: "tasks.dispatcher_stop",
              project_id: session.project.id,
            })
          : await client.operate(machineId, {
              command: "tasks.dispatcher_resume",
              project_id: session.project.id,
              expected_epoch: value.epoch,
            });
      if (outcome.state === "failed") {
        if (outcome.error.class === "conflict") setChanged(true);
        else setError(outcome.error);
      }
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setBusy(false);
      snapshot.refresh();
    }
  };
  const status = !value.enabled
    ? { kind: "stopped" as const, label: "Off. Turn automatic start on in Noli on desktop." }
    : value.stopped
      ? { kind: "stopped" as const, label: "Stopped" }
      : { kind: "running" as const, label: "Starting tasks automatically" };
  const rows: TasksRow[] = [
    {
      key: "status",
      render: () => (
        <StatusRow label="Dispatcher" status={status} testID="tasks.dispatcher.status" />
      ),
    },
  ];
  if (value.error) {
    const last = value.error;
    rows.push({ key: "error", render: () => <ListRow label="Last error" description={last} /> });
  }
  for (const item of value.items.slice(0, 10)) {
    rows.push({
      key: JSON.stringify(item.issue.resource),
      render: () => (
        <StatusRow
          label={reference(item.issue)}
          status={DISPATCH_STATUS[item.state]}
          description={
            item.detail ? `${DISPATCH_STATUS[item.state].label} · ${item.detail}` : undefined
          }
        />
      ),
    });
  }
  if (value.enabled) {
    rows.push({
      key: "controls",
      render: () => (
        <View style={{ padding: SPACE.md, gap: SPACE.xs }}>
          {value.stopped ? (
            <Button
              label="Resume automatic start"
              disabled={!session.online || busy}
              onPress={() => void act("resume")}
              testID="tasks.dispatcher.resume"
            />
          ) : (
            <Button
              label="Stop automatic start"
              tone="neutral"
              disabled={!session.online || busy}
              onPress={() => void act("stop")}
              testID="tasks.dispatcher.stop"
            />
          )}
          {changed ? (
            <Notice
              tone="warn"
              title="The dispatcher changed"
              detail="It changed since this phone read it, so nothing was resumed. Check it below and try again if you still want to."
              testID="tasks.dispatcher.changed"
            />
          ) : null}
          <ErrorNotice error={error} />
        </View>
      ),
    });
  }
  return [{ key: "dispatcher", title: "Automatic start", testID: "tasks.dispatcher", rows }];
}

/** A new issue: title and body, prepared for approval on the repository. */
function useNewIssue(session: ReadySession): TasksBlock {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const { prepare, busy, error, unresolved } = usePrepare(
    session.server.machineId,
    session.subject,
  );
  if (!open) {
    return {
      key: "newIssue",
      render: () => (
        <Button
          label="New issue"
          tone="neutral"
          disabled={!session.online}
          onPress={() => setOpen(true)}
          testID="tasks.newIssue"
        />
      ),
    };
  }
  return {
    key: "newIssue",
    render: () => (
      <Panel title="New issue" testID="tasks.newIssue.form">
        <TextArea
          value={title}
          onChangeText={setTitle}
          placeholder="Title"
          accessibilityLabel="Title"
          multiline={false}
          testID="tasks.newIssue.title"
        />
        <TextArea
          value={body}
          onChangeText={setBody}
          placeholder="Description"
          accessibilityLabel="Description"
          testID="tasks.newIssue.body"
        />
        <Button
          label="Request approval"
          disabled={!session.online || busy || !title.trim()}
          onPress={() =>
            void prepare({
              target: repositoryTarget(session.identity, session.context.account),
              payload: {
                kind: "issue",
                mutation: { action: "create", title: title.trim(), body },
              },
              precondition: { kind: "create" },
            }).then((prepared) => {
              if (prepared) {
                setOpen(false);
                setTitle("");
                setBody("");
              }
            })
          }
          testID="tasks.newIssue.submit"
        />
        <Button label="Cancel" tone="neutral" disabled={busy} onPress={() => setOpen(false)} />
        <ErrorNotice error={error} title="Not prepared" />
        {unresolved ? (
          <Notice
            tone="warn"
            title="The answer was lost"
            detail="Check the approval queue before preparing it again."
          />
        ) : null}
      </Panel>
    ),
  };
}

const styles = StyleSheet.create({
  projectTitle: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  filters: { flexDirection: "row", gap: SPACE.xs },
  projectName: { flexShrink: 1 },
});
