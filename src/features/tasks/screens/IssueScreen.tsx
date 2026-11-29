import type {
  ForgeIssue,
  ForgeIssueCommentObservation,
  ForgeIssueMutation,
  ForgeIssueWriteSnapshot,
  ForgeIssuesResponse,
  ForgeResourceHandle,
  ProjectBranches,
  Settings,
  TaskAttemptRole,
} from "@melonsmasher/noli-contracts";
import { approvalText } from "@melonsmasher/noli-presentation/forge";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useMemo, useState } from "react";
import { View } from "react-native";

import { useServerInfo, type UiErrorLike } from "../../../data";
import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { EmptyState } from "../../../ui/EmptyState";
import { ListRow } from "../../../ui/ListRow";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { SegmentedControl } from "../../../ui/SegmentedControl";
import { failureOf } from "../client";
import { useCachedRead, useProjectSession, useTasksClient, type ReadySession } from "../hooks";
import { attemptStatus, ROLE_LABEL } from "../model/attempts";
import {
  DECOMPOSE_LIMIT,
  decomposeProposal,
  editOwnComment,
  issueProposal,
  ownComments,
  sortedValues,
} from "../model/proposals";
import { preferredBase, startRequest } from "../model/start";
import { reference } from "../model/wording";
import { handleNumber, handleParam, type IssueParams } from "../routes";
import {
  ErrorNotice,
  Freshness,
  Panel,
  PlainText,
  SessionGate,
  StatusRow,
  TasksList,
  TasksScroll,
  TextArea,
  type TasksBlock,
  type TasksRow,
  type TasksSection,
} from "../ui";
import { useIssueAttempts, type IssueAttempts } from "../useIssueAttempts";
import { usePrepare } from "../usePrepare";
import { sameValue } from "../model/equal";

/** Hidden operation markers are not editable content (desktop `editableIssueBody`). */
function editableBody(body: string): string {
  return body.replace(/\n\n<!-- noli-op:[0-9a-f-]{36}:[0-9a-f]{64} -->\s*$/, "");
}

/**
 * An issue: its text and discussion, its attempts on every machine, starting
 * a new attempt, and the issue writes desktop offers, each prepared for
 * approval against a fresh read of the issue.
 */
export function IssueScreen({ route }: StaticScreenProps<IssueParams>) {
  const { machine, project, number } = route.params;
  const session = useProjectSession(machine, project);
  const handle = useMemo(() => handleParam(route.params.handle), [route.params.handle]);
  return (
    <SessionGate
      machine={machine}
      session={session}
      subject={`issue #${number}`}
      testID="taskIssue.screen"
    >
      {(ready) =>
        handle ? (
          <Issue session={ready} handle={handle} />
        ) : (
          <MissingHandle session={ready} what={`issue #${number}`} testID="taskIssue" />
        )
      }
    </SessionGate>
  );
}

export function MissingHandle({
  session,
  what,
  testID,
}: {
  readonly session: ReadySession;
  readonly what: string;
  readonly testID: string;
}) {
  const navigation = useNavigation();
  return (
    <TasksScroll centred testID={`${testID}.screen`}>
      <EmptyState
        title={`Open ${what} from its project`}
        detail="This link doesn't carry the forge's identity for it. Find it in the project's list."
        action={{
          label: `Open ${session.project.name}`,
          onPress: () =>
            navigation.navigate("Tasks", {
              machine: session.server.machineId,
              project: session.project.id,
            }),
          testID: `${testID}.project`,
        }}
        testID={`${testID}.missing`}
      />
    </TasksScroll>
  );
}

function Issue({
  session,
  handle,
}: {
  readonly session: ReadySession;
  readonly handle: ForgeResourceHandle;
}) {
  const client = useTasksClient();
  const machineId = session.server.machineId;
  const key = JSON.stringify(handle);
  const detail = useCachedRead<ForgeIssuesResponse>(
    machineId,
    `tasks/issue/${key}`,
    () =>
      client.read(machineId, {
        command: "forge.issues",
        owner: session.owner,
        request: { offline: false, read: { action: "detail", handle } },
      }),
    { online: session.online },
  );
  const discussion = useCachedRead<ForgeIssuesResponse>(
    machineId,
    `tasks/issue/${key}/discussion`,
    () =>
      client.read(machineId, {
        command: "forge.issues",
        owner: session.owner,
        request: {
          offline: false,
          read: { action: "timeline", handle, page: 1, stream: "discussion" },
        },
      }),
    { online: session.online },
  );
  const attempts = useIssueAttempts(handle);
  const issue =
    detail.value?.snapshot.data.type === "detail" ? detail.value.snapshot.data.value : null;
  const entries =
    discussion.value?.snapshot.data.type === "timeline"
      ? discussion.value.snapshot.data.value
      : null;
  const attemptRows = useAttemptsSection(session, handle, attempts);
  const start = useStartAttempt(session, issue ? handle : null, attempts.refresh);
  const writes = useIssueWrites(session, issue);
  const refresh = () => {
    detail.refresh();
    discussion.refresh();
    attempts.refresh();
  };
  const comments: TasksRow[] = (entries?.items ?? []).map((entry) => ({
    key: entry.id,
    render: () => (
      <View style={{ padding: SPACE.md, gap: SPACE.xxs }}>
        <AppText variant="caption" tone="muted">
          {`${entry.author ? approvalText(entry.author.login) : "Someone"} · ${new Date(entry.created_ms).toLocaleString()}`}
        </AppText>
        <PlainText>
          {entry.body ? approvalText(entry.body) : approvalText(entry.event.replaceAll("_", " "))}
        </PlainText>
      </View>
    ),
  }));
  if (entries && !entries.items.length) {
    comments.push({ key: "none", render: () => <ListRow label="No comments yet" /> });
  }
  if (entries?.next_page) {
    comments.push({
      key: "older",
      render: () => (
        <ListRow label="Older comments are on the forge" description={handle.web_url} />
      ),
    });
  }
  return (
    <TasksList
      refreshing={detail.loading || attempts.loading}
      onRefresh={session.online ? refresh : undefined}
      header={
        <>
          <View style={{ gap: SPACE.xxs }}>
            <AppText
              variant="headline"
              weight="heavy"
              accessibilityRole="header"
              selectable
              testID="taskIssue.title"
            >
              {issue ? approvalText(issue.title) : reference(handle)}
            </AppText>
            {issue ? (
              <AppText variant="footnote" tone="muted">
                {[
                  reference(handle),
                  issue.state === "closed" ? "Closed" : "Open",
                  issue.author ? `by ${approvalText(issue.author.login)}` : null,
                  issue.milestone ? `milestone ${approvalText(issue.milestone.title)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </AppText>
            ) : null}
            <Freshness
              live={detail.live}
              savedMs={detail.savedMs}
              forge={detail.value?.snapshot.freshness}
              testID="taskIssue.freshness"
            />
          </View>
          <ErrorNotice error={detail.error} testID="taskIssue.error" />
        </>
      }
      parts={[
        issue && {
          key: "body",
          render: () => (
            <Panel title="Description" testID="taskIssue.body">
              <PlainText>
                {issue.body ? approvalText(editableBody(issue.body)) : "No description."}
              </PlainText>
              {issue.labels.length ? (
                <PlainText>{`Labels: ${issue.labels.map(approvalText).join(", ")}`}</PlainText>
              ) : null}
              {issue.assignees.length ? (
                <PlainText>{`Assignees: ${issue.assignees.map((user) => approvalText(user.login)).join(", ")}`}</PlainText>
              ) : null}
            </Panel>
          ),
        },
        attemptRows,
        start,
        writes,
        {
          key: "discussion",
          title: "Discussion",
          testID: "taskIssue.discussion",
          rows: comments,
        },
      ]}
      testID="taskIssue.screen"
    />
  );
}

/** The issue's attempts on every paired machine, newest first, with older pages on request. */
function useAttemptsSection(
  session: ReadySession,
  handle: ForgeResourceHandle,
  attempts: IssueAttempts,
): TasksSection {
  const navigation = useNavigation();
  const rows: TasksRow[] = attempts.rows.map((row) => {
    const attemptId = row.history.attempt.association.attempt_id;
    return {
      key: `${row.serverId}:${attemptId}`,
      render: () => {
        const status = attemptStatus(row.history);
        const elsewhere = row.machineId !== session.server.machineId;
        return (
          <StatusRow
            label={`${ROLE_LABEL[row.history.admission.role]} · ${new Date(row.history.attempt.created_ms).toLocaleString()}`}
            status={status}
            description={elsewhere ? `${status.label} on another machine` : undefined}
            onPress={() =>
              navigation.navigate("TaskAttempt", {
                machine: row.machineId,
                project: row.history.attempt.association.project_id,
                attempt: attemptId,
              })
            }
            testID={`taskIssue.attempt.${attemptId}`}
          />
        );
      },
    };
  });
  if (!attempts.rows.length && !attempts.loading) {
    rows.push({
      key: "none",
      render: () => <ListRow label={`No attempts for ${reference(handle)} yet`} />,
    });
  }
  if (attempts.hasOlder) {
    rows.push({
      key: "older",
      render: () => (
        <ListRow
          label="Show older attempts"
          disabled={attempts.loading}
          onPress={attempts.older}
          testID="taskIssue.attempts.older"
        />
      ),
    });
  }
  for (const [machine, error] of attempts.errors) {
    rows.push({
      key: `error:${machine}`,
      render: () => (
        <ListRow label="A machine couldn't list its attempts" description={error.message} />
      ),
    });
  }
  return { key: "attempts", title: "Attempts", testID: "taskIssue.attempts", rows };
}

const ROLES: readonly TaskAttemptRole[] = ["writer", "reviewer", "researcher"];

/** `tasks.start` on the machine that owns the project, then its thread; null until the issue is read. */
function useStartAttempt(
  session: ReadySession,
  handle: ForgeResourceHandle | null,
  onStarted: () => void,
): TasksBlock | null {
  const client = useTasksClient();
  const navigation = useNavigation();
  const machineId = session.server.machineId;
  const [role, setRole] = useState<TaskAttemptRole>("writer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const [lost, setLost] = useState(false);
  const branches = useCachedRead<ProjectBranches>(
    machineId,
    handle ? `tasks/branches/${session.project.id}` : null,
    () => client.read(machineId, { command: "projects.branches", project_id: session.project.id }),
    { online: session.online, persist: false },
  );
  const settings = useCachedRead<Settings>(
    machineId,
    handle ? "tasks/settings" : null,
    () => client.read(machineId, { command: "settings.get" }),
    { online: session.online, persist: false },
  );
  if (!handle) return null;
  const base = branches.value
    ? preferredBase(
        branches.value,
        session.project.default_branch,
        settings.value?.remote_branch_preferences?.[session.identity.key],
      )
    : null;
  const start = async () => {
    if (!base || busy) return;
    setBusy(true);
    setError(null);
    setLost(false);
    try {
      const request = startRequest(
        session.project.id,
        { ...handle, account: session.context.account },
        base,
        role,
        settings.value,
      );
      const outcome = await client.operate(machineId, { command: "tasks.start", request });
      if (outcome.state === "failed") setError(outcome.error);
      else if (outcome.state === "unresolved" || !outcome.result) setLost(true);
      else if (outcome.result.thread_created) {
        navigation.navigate("Thread", {
          machine: machineId,
          thread: outcome.result.association.thread_id,
        });
      } else {
        navigation.navigate("TaskAttempt", {
          machine: machineId,
          project: session.project.id,
          attempt: outcome.result.association.attempt_id,
        });
      }
      onStarted();
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const baseName = base
    ? (branches.value?.branches.find((branch) => branch.reference === base)?.name ?? base)
    : null;
  return {
    key: "start",
    render: () => (
      <Panel title="Start an attempt" testID="taskIssue.start">
        <SegmentedControl
          segments={ROLES.map((value) => ({ value, label: ROLE_LABEL[value] }))}
          value={role}
          onChange={setRole}
          accessibilityLabel="Attempt role"
          testID="taskIssue.start.role"
        />
        <AppText variant="footnote" tone="muted" testID="taskIssue.start.base">
          {baseName
            ? `From ${baseName} on ${session.server.label}`
            : branches.loading
              ? "Reading branches…"
              : "No branch to start from."}
        </AppText>
        <Button
          label="Start attempt"
          disabled={!session.online || !base || busy}
          busy={busy}
          onPress={() => void start()}
          testID="taskIssue.start.submit"
        />
        <ErrorNotice
          error={error ?? branches.error}
          title="Not started"
          testID="taskIssue.start.error"
        />
        {lost ? (
          <Notice
            tone="warn"
            title="The answer was lost"
            detail="Pull to refresh the attempts before starting again."
            testID="taskIssue.start.lost"
          />
        ) : null}
      </Panel>
    ),
  };
}

type WriteKind =
  "comment" | "editComment" | "edit" | "labels" | "assignees" | "milestone" | "child" | "decompose";

const WRITE_LABEL: Readonly<Record<WriteKind, string>> = {
  comment: "Comment",
  editComment: "Edit one of your comments",
  edit: "Edit title and description",
  labels: "Labels",
  assignees: "Assignees",
  milestone: "Milestone",
  child: "Add a child issue",
  decompose: "Split into new issues",
};

/**
 * The issue writes desktop offers (`IssueEditor`, `ForgeIssueMutation`):
 * each reads the issue's current write state first and pins it in the
 * precondition, then opens its approval.
 */
function useIssueWrites(session: ReadySession, issue: ForgeIssue | null): TasksSection | null {
  const client = useTasksClient();
  const machineId = session.server.machineId;
  const { prepare, busy, error, unresolved } = usePrepare(machineId, session.subject);
  const [open, setOpen] = useState<WriteKind | null>(null);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [items, setItems] = useState<{ title: string; body: string }[]>([{ title: "", body: "" }]);
  const [readError, setReadError] = useState<UiErrorLike | null>(null);
  /** Your comments, read with their identity, body and timestamp for `edit_own_comment`. */
  const [mine, setMine] = useState<readonly ForgeIssueCommentObservation[] | null>(null);
  const [chosen, setChosen] = useState<ForgeIssueCommentObservation | null>(null);
  const info = useServerInfo(machineId, { enabled: false });
  const userId =
    info.info?.forges
      .flatMap((forge) => forge.accounts)
      .find((account) => account.id === session.context.account)?.user_id ?? null;
  if (!issue) return null;
  const github = issue.handle.repository.provider === "github";

  const begin = (kind: WriteKind) => {
    setOpen(kind);
    setReadError(null);
    setTitle(issue.title);
    setText(
      kind === "edit"
        ? editableBody(issue.body ?? "")
        : kind === "assignees"
          ? issue.assignees.map((user) => (github ? user.login : user.id)).join(", ")
          : kind === "milestone"
            ? (issue.milestone?.title ?? "")
            : "",
    );
    setItems([{ title: "", body: "" }]);
    setMine(null);
    setChosen(null);
    if (kind === "editComment") {
      void client
        .read(machineId, {
          command: "forge.issue_write_read",
          owner: session.owner,
          target: issue.handle,
          comments: true,
        })
        .then(
          (result) => setMine(ownComments(result.comments ?? [], userId)),
          (cause: unknown) => setReadError(failureOf(cause)),
        );
    }
  };

  /** A fresh write read, then the proposal; never a precondition from cached data. */
  const send = async (
    mutation: (current: ForgeIssueWriteSnapshot) => ForgeIssueMutation | "decompose",
  ) => {
    setReadError(null);
    try {
      const current = await readCurrent();
      const built = mutation(current);
      const proposal =
        built === "decompose"
          ? decomposeProposal(issue.handle, items, current, () => globalThis.crypto.randomUUID())
          : issueProposal(issue.handle, built, current);
      if (await prepare(proposal)) setOpen(null);
    } catch (cause) {
      setReadError(failureOf(cause));
    }
  };
  const readCurrent = async (): Promise<ForgeIssueWriteSnapshot> => {
    const result = await client.read(machineId, {
      command: "forge.issue_write_read",
      owner: session.owner,
      target: issue.handle,
      comments: false,
    });
    return result.snapshot;
  };
  const list = (value: string) => sortedValues(value.split(","));
  const closed = issue.state === "closed";
  const editor = (open: WriteKind) => (
    <View style={{ padding: SPACE.md, gap: SPACE.sm }} testID={`taskIssue.editor.${open}`}>
      <AppText variant="footnote" weight="semibold">
        {WRITE_LABEL[open]}
      </AppText>
      {open === "editComment" ? (
        chosen ? (
          <TextArea
            value={text}
            onChangeText={setText}
            placeholder="Comment"
            accessibilityLabel="Comment"
            testID="taskIssue.editor.text"
          />
        ) : mine ? (
          mine.length ? (
            mine.map((comment) => (
              <ListRow
                key={JSON.stringify(comment.handle.resource)}
                label={approvalText(comment.body).slice(0, 120) || "(empty)"}
                description={comment.updated_at}
                onPress={() => (setChosen(comment), setText(comment.body))}
                testID="taskIssue.ownComment"
              />
            ))
          ) : (
            <AppText variant="footnote" tone="muted">
              {"You haven't commented on this issue."}
            </AppText>
          )
        ) : (
          <AppText variant="footnote" tone="muted">
            Reading your comments…
          </AppText>
        )
      ) : null}
      {open === "comment" ? (
        <TextArea
          value={text}
          onChangeText={setText}
          placeholder="Comment"
          accessibilityLabel="Comment"
          testID="taskIssue.editor.text"
        />
      ) : null}
      {open === "edit" ? (
        <>
          <TextArea
            value={title}
            onChangeText={setTitle}
            placeholder="Title"
            accessibilityLabel="Title"
            multiline={false}
          />
          <TextArea
            value={text}
            onChangeText={setText}
            placeholder="Description"
            accessibilityLabel="Description"
          />
        </>
      ) : null}
      {open === "labels" ? (
        <>
          {issue.labels.map((label) => (
            <ListRow
              key={label}
              label={approvalText(label)}
              description="Remove this label"
              disabled={busy}
              onPress={() => void send(() => ({ action: "remove_label", label }))}
              testID={`taskIssue.label.${label}`}
            />
          ))}
          <TextArea
            value={text}
            onChangeText={setText}
            placeholder="Labels to add, comma separated"
            accessibilityLabel="Labels to add"
            multiline={false}
            testID="taskIssue.editor.text"
          />
        </>
      ) : null}
      {open === "assignees" ? (
        <TextArea
          value={text}
          onChangeText={setText}
          placeholder={
            github ? "GitHub logins, comma separated" : "GitLab user ids, comma separated"
          }
          accessibilityLabel="Assignees"
          multiline={false}
          testID="taskIssue.editor.text"
        />
      ) : null}
      {open === "milestone" ? (
        <TextArea
          value={text}
          onChangeText={setText}
          placeholder="Exact milestone title; empty clears it"
          accessibilityLabel="Milestone title"
          multiline={false}
          testID="taskIssue.editor.text"
        />
      ) : null}
      {open === "child" ? (
        <ChildPicker
          session={session}
          parent={issue.handle}
          busy={busy}
          onPick={(child) => void send(() => ({ action: "add_sub_issue", child }))}
        />
      ) : null}
      {open === "decompose" ? (
        <>
          {items.map((item, index) => (
            <View key={index} style={{ gap: SPACE.xs }}>
              <TextArea
                value={item.title}
                onChangeText={(value) =>
                  setItems(
                    items.map((entry, at) => (at === index ? { ...entry, title: value } : entry)),
                  )
                }
                placeholder={`Issue ${index + 1} title`}
                accessibilityLabel={`Issue ${index + 1} title`}
                multiline={false}
              />
              <TextArea
                value={item.body}
                onChangeText={(value) =>
                  setItems(
                    items.map((entry, at) => (at === index ? { ...entry, body: value } : entry)),
                  )
                }
                placeholder={`Issue ${index + 1} description`}
                accessibilityLabel={`Issue ${index + 1} description`}
              />
            </View>
          ))}
          <Button
            label="Add another issue"
            tone="neutral"
            disabled={items.length >= DECOMPOSE_LIMIT}
            onPress={() => setItems([...items, { title: "", body: "" }])}
          />
        </>
      ) : null}
      {open !== "child" ? (
        <Button
          label="Request approval"
          disabled={!session.online || busy}
          busy={busy}
          onPress={() =>
            void send(() => {
              switch (open) {
                case "comment":
                  if (!text.trim()) throw new Error("Write a comment first.");
                  return { action: "comment", body: text };
                case "edit":
                  return { action: "edit", title: title.trim() || null, body: text };
                case "labels":
                  if (!list(text).length) throw new Error("Type the labels to add.");
                  return { action: "add_labels", labels: list(text) };
                case "assignees":
                  return { action: "assignees", users: list(text) };
                case "milestone":
                  return {
                    action: "milestone",
                    title: text.trim() || null,
                    milestone: null,
                    number: null,
                  };
                case "decompose":
                  return "decompose";
                case "editComment":
                  if (!chosen) throw new Error("Choose one of your comments first.");
                  return editOwnComment(chosen, text);
              }
            })
          }
          testID="taskIssue.editor.submit"
        />
      ) : null}
      <Button label="Cancel" tone="neutral" disabled={busy} onPress={() => setOpen(null)} />
    </View>
  );
  const rows: TasksRow[] = (Object.keys(WRITE_LABEL) as WriteKind[])
    .filter((kind) => open !== kind)
    .map((kind) => ({
      key: kind,
      render: () => (
        <ListRow
          label={WRITE_LABEL[kind]}
          disabled={!session.online}
          onPress={() => begin(kind)}
          testID={`taskIssue.write.${kind}`}
        />
      ),
    }));
  rows.push({
    key: "state",
    render: () => (
      <ListRow
        label={closed ? "Reopen issue" : "Close issue"}
        disabled={!session.online || busy}
        onPress={() => void send(() => ({ action: "state", closed: !closed }))}
        testID="taskIssue.write.state"
      />
    ),
  });
  if (open) {
    rows.push({ key: "editor", render: () => editor(open) });
  }
  const failure = readError ?? error;
  if (failure || unresolved) {
    rows.push({
      key: "error",
      render: () => (
        <View style={{ padding: SPACE.md, gap: SPACE.sm }}>
          <ErrorNotice error={failure} title="Not prepared" testID="taskIssue.write.error" />
          {unresolved ? (
            <Notice
              tone="warn"
              title="The answer was lost"
              detail="Check the approval queue before preparing it again."
            />
          ) : null}
        </View>
      ),
    });
  }
  return { key: "writes", title: "Change this issue", testID: "taskIssue.writes", rows };
}

/** Pick an open issue of the same repository to add as a child. */
function ChildPicker({
  session,
  parent,
  busy,
  onPick,
}: {
  readonly session: ReadySession;
  readonly parent: ForgeResourceHandle;
  readonly busy: boolean;
  readonly onPick: (child: ForgeResourceHandle) => void;
}) {
  const client = useTasksClient();
  const machineId = session.server.machineId;
  const open = useCachedRead<ForgeIssuesResponse>(
    machineId,
    `tasks/children/${JSON.stringify(session.owner)}`,
    () =>
      client.read(machineId, {
        command: "forge.issues",
        owner: session.owner,
        request: {
          offline: false,
          read: {
            action: "list",
            page: 1,
            query:
              session.repository.id.provider === "github"
                ? { provider: "github", qualifiers: "is:open" }
                : {
                    provider: "gitlab",
                    search: "",
                    state: "opened",
                    labels: [],
                    order_by: "updated_at",
                    sort: "desc",
                  },
          },
        },
      }),
    { online: session.online, persist: false },
  );
  const items =
    open.value?.snapshot.data.type === "list" ? open.value.snapshot.data.value.items : [];
  return (
    <>
      {items
        .filter((issue) => !sameValue(issue.handle.resource, parent.resource))
        .slice(0, 25)
        .map((issue) => (
          <ListRow
            key={JSON.stringify(issue.handle.resource)}
            label={`#${handleNumber(issue.handle)} ${approvalText(issue.title)}`}
            disabled={busy}
            onPress={() => onPick(issue.handle)}
          />
        ))}
      <ErrorNotice error={open.error} />
    </>
  );
}
