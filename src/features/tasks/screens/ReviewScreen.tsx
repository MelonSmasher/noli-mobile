import type {
  ForgeMergeAction,
  ForgeMergeMethod,
  ForgeMergeMode,
  ForgeMergePreview,
  ForgeResourceHandle,
  ForgeReviewAction,
  ForgeReviewDetail,
  ForgeReviewsResponse,
  ForgeReviewThread,
  GithubReviewEvent,
} from "@melonsmasher/noli-contracts";
import { approvalText } from "@melonsmasher/noli-presentation/forge";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useMemo, useState } from "react";
import { View } from "react-native";

import type { UiErrorLike } from "../../../data";
import { AppText } from "../../../ui/AppText";
import { Button } from "../../../ui/Button";
import { ListRow } from "../../../ui/ListRow";
import { SPACE } from "../../../ui/metrics";
import { Notice } from "../../../ui/Notice";
import { SegmentedControl } from "../../../ui/SegmentedControl";
import { failureOf } from "../client";
import { useCachedRead, useProjectSession, useTasksClient, type ReadySession } from "../hooks";
import { mergeProposal, reviewerIdentities, reviewProposal } from "../model/proposals";
import { reference } from "../model/wording";
import { handleParam, type ReviewParams } from "../routes";
import {
  ErrorNotice,
  Freshness,
  Panel,
  PlainText,
  SessionGate,
  TasksList,
  TextArea,
  type TasksBlock,
  type TasksRow,
  type TasksSection,
} from "../ui";
import { usePrepare } from "../usePrepare";
import { MissingHandle } from "./IssueScreen";
import { sameValue } from "../model/equal";

/**
 * A review (pull or merge request): its text, threads, the review writes
 * desktop offers, its CI, and merging through a fresh exact-revision
 * preview, an approval and a separate destructive confirmation.
 */
export function ReviewScreen({ route }: StaticScreenProps<ReviewParams>) {
  const { machine, project, number } = route.params;
  const session = useProjectSession(machine, project);
  const handle = useMemo(() => handleParam(route.params.handle), [route.params.handle]);
  return (
    <SessionGate
      machine={machine}
      session={session}
      subject={`review ${number}`}
      testID="taskReview.screen"
    >
      {(ready) =>
        handle ? (
          <Review session={ready} handle={handle} />
        ) : (
          <MissingHandle session={ready} what={`review ${number}`} testID="taskReview" />
        )
      }
    </SessionGate>
  );
}

function Review({
  session,
  handle,
}: {
  readonly session: ReadySession;
  readonly handle: ForgeResourceHandle;
}) {
  const client = useTasksClient();
  const navigation = useNavigation();
  const machineId = session.server.machineId;
  const key = JSON.stringify(handle);
  const readDetail = async (): Promise<ForgeReviewDetail> => {
    const response = await client.read(machineId, {
      command: "forge.reviews",
      owner: session.owner,
      request: { offline: false, read: { op: "detail", handle } },
    });
    if (response.snapshot.data.kind !== "detail")
      throw new Error("The machine didn't return the review.");
    return response.snapshot.data.data;
  };
  const detail = useCachedRead<ForgeReviewsResponse>(
    machineId,
    `tasks/review/${key}`,
    () =>
      client.read(machineId, {
        command: "forge.reviews",
        owner: session.owner,
        request: { offline: false, read: { op: "detail", handle } },
      }),
    { online: session.online },
  );
  const review =
    detail.value?.snapshot.data.kind === "detail" ? detail.value.snapshot.data.data : null;
  const threads = useCachedRead<ForgeReviewsResponse>(
    machineId,
    review ? `tasks/review/${key}/threads/${review.revision.head_sha}` : null,
    () =>
      client.read(machineId, {
        command: "forge.reviews",
        owner: session.owner,
        request: {
          offline: false,
          read: { op: "threads", handle, page: 1, cursor: null },
        },
      }),
    { online: session.online },
  );
  const threadList =
    threads.value?.snapshot.data.kind === "threads" ? threads.value.snapshot.data.data.items : [];
  const { prepare, busy, error, unresolved } = usePrepare(machineId, session.subject);
  const [readError, setReadError] = useState<UiErrorLike | null>(null);
  // Replies being written, by thread; kept here so scrolling a thread away keeps its text.
  const [replies, setReplies] = useState<Readonly<Record<string, string>>>({});

  /** Every review write is pinned to a revision read right before it. */
  const propose = async (action: ForgeReviewAction) => {
    setReadError(null);
    try {
      const fresh = await readDetail();
      return await prepare(reviewProposal(fresh, action));
    } catch (cause) {
      setReadError(failureOf(cause));
      return false;
    }
  };
  const merge = useMerge(session, review);
  const writes = useReviewWrites(review, session.online, busy, propose);
  const threadRows: TasksRow[] = threadList.map((thread, index) => {
    const id = JSON.stringify(thread.handle.resource);
    return {
      key: id,
      render: () => (
        <ThreadRow
          thread={thread}
          reply={replies[id] ?? null}
          onReply={(text) =>
            setReplies((prior) => {
              const { [id]: _dropped, ...rest } = prior;
              return text === null ? rest : { ...rest, [id]: text };
            })
          }
          online={session.online}
          busy={busy}
          propose={propose}
          testID={`taskReview.thread.${index}`}
        />
      ),
    };
  });
  const writeError = readError ?? error;

  return (
    <TasksList
      refreshing={detail.loading}
      onRefresh={session.online ? () => (detail.refresh(), threads.refresh()) : undefined}
      header={
        <>
          <View style={{ gap: SPACE.xxs }}>
            <AppText
              variant="headline"
              weight="heavy"
              accessibilityRole="header"
              selectable
              testID="taskReview.title"
            >
              {review ? approvalText(review.title) : reference(handle)}
            </AppText>
            {review ? (
              <AppText variant="footnote" tone="muted">
                {`${reference(handle)} · ${review.head_ref} → ${review.base_ref}${review.draft ? " · draft" : ""}${review.open ? "" : " · closed"}`}
              </AppText>
            ) : null}
            <Freshness
              live={detail.live}
              savedMs={detail.savedMs}
              forge={detail.value?.snapshot.freshness}
              testID="taskReview.freshness"
            />
          </View>
          <ErrorNotice error={detail.error} testID="taskReview.error" />
        </>
      }
      parts={[
        review && {
          key: "description",
          render: () => (
            <Panel title="Description">
              <PlainText>{review.body ? approvalText(review.body) : "No description."}</PlainText>
            </Panel>
          ),
        },
        review && {
          key: "ci",
          rows: [
            {
              key: "ci",
              render: () => (
                <ListRow
                  label="CI"
                  description={`Pipelines and jobs for ${review.revision.head_sha.slice(0, 12)}`}
                  onPress={() =>
                    navigation.navigate("TaskCi", {
                      machine: machineId,
                      project: session.project.id,
                      sha: review.revision.head_sha,
                      ref: review.head_ref,
                      review: key,
                    })
                  }
                  testID="taskReview.ci"
                />
              ),
            },
          ],
        },
        merge,
        writes,
        {
          key: "threads",
          title: "Threads",
          testID: "taskReview.threads",
          rows: threadRows.length
            ? threadRows
            : [{ key: "none", render: () => <ListRow label="No review threads" /> }],
        },
        writeError
          ? {
              key: "write.error",
              render: () => (
                <ErrorNotice
                  error={writeError}
                  title="Not prepared"
                  testID="taskReview.write.error"
                />
              ),
            }
          : null,
        unresolved
          ? {
              key: "unresolved",
              render: () => (
                <Notice
                  tone="warn"
                  title="The answer was lost"
                  detail="Check the approval queue before preparing it again."
                />
              ),
            }
          : null,
      ]}
      testID="taskReview.screen"
    />
  );
}

type Propose = (action: ForgeReviewAction) => Promise<boolean>;

function ThreadRow({
  thread,
  reply,
  onReply,
  online,
  busy,
  propose,
  testID,
}: {
  readonly thread: ForgeReviewThread;
  /** The reply being written, or null when none is open. */
  readonly reply: string | null;
  readonly onReply: (reply: string | null) => void;
  readonly online: boolean;
  readonly busy: boolean;
  readonly propose: Propose;
  readonly testID: string;
}) {
  // Every comment is shown before Reply or Resolve is offered.
  return (
    <View style={{ padding: SPACE.md, gap: SPACE.xs }} testID={testID}>
      <AppText variant="caption" tone="muted">
        {[
          thread.path ? `${thread.path}${thread.line ? `:${thread.line}` : ""}` : "General",
          thread.resolved ? "resolved" : null,
          thread.outdated ? "outdated" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </AppText>
      {thread.comments.map((comment) => (
        <PlainText key={comment.id}>
          {`${comment.author ? approvalText(comment.author.login) : "Someone"}: ${approvalText(comment.body)}`}
        </PlainText>
      ))}
      {thread.comments_truncated ? (
        <AppText variant="caption" tone="muted" testID="taskReview.thread.truncated">
          More replies are on the forge; read them there before resolving.
        </AppText>
      ) : null}
      {reply !== null ? (
        <>
          <TextArea
            value={reply}
            onChangeText={onReply}
            placeholder="Reply"
            accessibilityLabel="Reply"
          />
          <Button
            label="Request approval"
            disabled={!online || busy || !reply.trim()}
            onPress={() =>
              void propose({ action: "reply", thread: thread.handle, body: reply }).then(
                (done) => done && onReply(null),
              )
            }
          />
          <Button label="Cancel" tone="neutral" onPress={() => onReply(null)} />
        </>
      ) : (
        <View style={{ flexDirection: "row", gap: SPACE.xs, flexWrap: "wrap" }}>
          {thread.can_reply ? (
            <Button
              label="Reply"
              tone="neutral"
              disabled={!online || busy}
              onPress={() => onReply("")}
            />
          ) : null}
          {thread.resolved ? (
            thread.can_unresolve ? (
              <Button
                label="Unresolve"
                tone="neutral"
                disabled={!online || busy}
                onPress={() =>
                  void propose({ action: "set_resolved", thread: thread.handle, resolved: false })
                }
              />
            ) : null
          ) : thread.can_resolve ? (
            <Button
              label="Resolve"
              tone="neutral"
              disabled={!online || busy}
              onPress={() =>
                void propose({ action: "set_resolved", thread: thread.handle, resolved: true })
              }
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

type Write = "update" | "reviewers" | "review";

/** Edit, draft, reviewers, and the provider's own review (GitHub event or GitLab approval). */
function useReviewWrites(
  review: ForgeReviewDetail | null,
  online: boolean,
  busy: boolean,
  propose: Propose,
): TasksSection | null {
  const [open, setOpen] = useState<Write | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [base, setBase] = useState("");
  const [text, setText] = useState("");
  const [event, setEvent] = useState<GithubReviewEvent>("approve");
  const [problem, setProblem] = useState<string | null>(null);
  if (!review) return null;
  const github = review.handle.repository.provider === "github";
  const permissions = review.permissions;
  const close = (done: boolean) => done && setOpen(null);
  const rows: TasksRow[] = [];
  if (permissions.update && open !== "update") {
    rows.push({
      key: "update",
      render: () => (
        <ListRow
          label="Edit title, description and base"
          disabled={!online}
          onPress={() => {
            setTitle(review.title);
            setBody(review.body);
            setBase(review.base_ref);
            setOpen("update");
          }}
          testID="taskReview.write.update"
        />
      ),
    });
  }
  if (permissions.update) {
    rows.push({
      key: "draft",
      render: () => (
        <ListRow
          label={review.draft ? "Mark as ready" : "Mark as draft"}
          disabled={!online || busy}
          onPress={() => void propose({ action: "set_draft", draft: !review.draft })}
          testID="taskReview.write.draft"
        />
      ),
    });
  }
  if (permissions.request_reviewers && open !== "reviewers") {
    rows.push({
      key: "reviewers",
      render: () => (
        <ListRow
          label="Request reviewers"
          disabled={!online}
          onPress={() => {
            setText(review.reviewers.map((user) => (github ? user.login : user.id)).join(", "));
            setOpen("reviewers");
          }}
          testID="taskReview.write.reviewers"
        />
      ),
    });
  }
  if (github && permissions.github_review && open !== "review") {
    rows.push({
      key: "review",
      render: () => (
        <ListRow
          label="Review"
          disabled={!online}
          onPress={() => (setText(""), setOpen("review"))}
          testID="taskReview.write.review"
        />
      ),
    });
  }
  if (!github && permissions.gitlab_approve) {
    rows.push({
      key: "approve",
      render: () => (
        <ListRow
          label="Approve"
          disabled={!online || busy}
          onPress={() => void propose({ action: "gitlab_approval", approve: true })}
          testID="taskReview.write.approve"
        />
      ),
    });
  }
  if (!github && permissions.gitlab_unapprove) {
    rows.push({
      key: "unapprove",
      render: () => (
        <ListRow
          label="Unapprove"
          disabled={!online || busy}
          onPress={() => void propose({ action: "gitlab_approval", approve: false })}
          testID="taskReview.write.unapprove"
        />
      ),
    });
  }
  if (open) {
    rows.push({
      key: "editor",
      render: () => (
        <View style={{ padding: SPACE.md, gap: SPACE.sm }} testID={`taskReview.editor.${open}`}>
          {open === "update" ? (
            <>
              <TextArea
                value={title}
                onChangeText={setTitle}
                placeholder="Title"
                accessibilityLabel="Title"
                multiline={false}
              />
              <TextArea
                value={body}
                onChangeText={setBody}
                placeholder="Description"
                accessibilityLabel="Description"
              />
              <TextArea
                value={base}
                onChangeText={setBase}
                placeholder="Target branch"
                accessibilityLabel="Target branch"
                multiline={false}
              />
            </>
          ) : null}
          {open === "reviewers" ? (
            <TextArea
              value={text}
              onChangeText={setText}
              placeholder={
                github ? "GitHub logins, comma separated" : "GitLab user ids, comma separated"
              }
              accessibilityLabel="Reviewers"
              multiline={false}
            />
          ) : null}
          {open === "review" ? (
            <>
              <SegmentedControl
                segments={[
                  { value: "approve", label: "Approve" },
                  { value: "request_changes", label: "Request changes" },
                  { value: "comment", label: "Comment" },
                ]}
                value={event}
                onChange={setEvent}
                accessibilityLabel="Review decision"
              />
              <TextArea
                value={text}
                onChangeText={setText}
                placeholder="Review comment"
                accessibilityLabel="Review comment"
              />
            </>
          ) : null}
          <Button
            label="Request approval"
            disabled={!online || busy}
            onPress={() => {
              setProblem(null);
              try {
                if (open === "update") {
                  void propose({
                    action: "update",
                    title: title.trim() !== review.title ? title.trim() : null,
                    body: body !== review.body ? body : null,
                    base_ref: base.trim() !== review.base_ref ? base.trim() : null,
                  }).then(close);
                } else if (open === "reviewers") {
                  void propose({
                    action: "set_reviewers",
                    users: reviewerIdentities(text, github),
                  }).then(close);
                } else {
                  void propose({ action: "github_review", event, body: text }).then(close);
                }
              } catch (cause) {
                setProblem(cause instanceof Error ? cause.message : String(cause));
              }
            }}
            testID="taskReview.editor.submit"
          />
          <Button label="Cancel" tone="neutral" onPress={() => setOpen(null)} />
          {problem ? <Notice tone="bad" title="Check the values" detail={problem} /> : null}
        </View>
      ),
    });
  }
  return { key: "writes", title: "Change this review", testID: "taskReview.writes", rows };
}

const METHOD_LABEL: Readonly<Record<ForgeMergeMethod, string>> = {
  squash: "Squash",
  merge: "Merge commit",
  rebase: "Rebase",
  fast_forward: "Fast-forward",
};

/**
 * Merge (desktop `MergePreview`): preview the exact head, target, method and
 * mode; the approval is prepared from that preview's snapshot only, and a
 * changed head or protections make the server refuse it.
 */
function useMerge(session: ReadySession, review: ForgeReviewDetail | null): TasksBlock | null {
  const client = useTasksClient();
  const machineId = session.server.machineId;
  const github = review?.handle.repository.provider === "github";
  const methods: readonly ForgeMergeMethod[] = github
    ? ["squash", "merge", "rebase"]
    : ["squash", "merge", "fast_forward"];
  const [method, setMethod] = useState<ForgeMergeMethod>("squash");
  const [mode, setMode] = useState<ForgeMergeMode>("merge");
  const [preview, setPreview] = useState<{
    readonly value: ForgeMergePreview;
    readonly action: ForgeMergeAction;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorLike | null>(null);
  const { prepare, busy: preparing, error: prepareError } = usePrepare(machineId, session.subject);
  if (!review) return null;
  const action: ForgeMergeAction = {
    head_sha: review.revision.head_sha,
    target_ref: review.base_ref,
    method,
    mode,
  };
  const unavailable = !session.online || !review.open || review.draft;
  // A preview is for exactly the action on screen.
  const current = preview && sameValue(preview.action, action) ? preview.value : null;
  const read = async () => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const value = await client.read(machineId, {
        command: "forge.merge_preview",
        owner: session.owner,
        request: { target: review.handle, action },
      });
      setPreview({ value, action });
    } catch (cause) {
      setError(failureOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const request = () => {
    if (!current) return;
    try {
      void prepare(mergeProposal(current, review.handle, action)).then(
        (done) => done && setPreview(null),
      );
    } catch (cause) {
      setPreview(null);
      setError(failureOf(cause));
    }
  };
  const ready =
    current &&
    !current.blockers.length &&
    current.snapshot.requirements.complete &&
    current.actor.id === current.snapshot.actor_id;
  return {
    key: "merge",
    render: () => (
      <Panel title="Merge" testID="taskReview.merge">
        {review.draft ? (
          <AppText variant="footnote" tone="muted">
            Mark it as ready before merging.
          </AppText>
        ) : null}
        <SegmentedControl
          segments={methods.map((value) => ({ value, label: METHOD_LABEL[value] }))}
          value={method}
          onChange={setMethod}
          accessibilityLabel="Merge method"
          testID="taskReview.merge.method"
        />
        <SegmentedControl
          segments={[
            { value: "merge", label: "Merge now" },
            { value: "enqueue", label: github ? "Merge queue" : "Merge train" },
          ]}
          value={mode}
          onChange={setMode}
          accessibilityLabel="Merge mode"
          testID="taskReview.merge.mode"
        />
        <Button
          label="Preview the merge"
          tone="neutral"
          disabled={unavailable || busy}
          busy={busy}
          onPress={() => void read()}
          testID="taskReview.merge.preview"
        />
        {current ? (
          <View style={{ gap: SPACE.xs }} testID="taskReview.merge.result">
            <PlainText>{`${approvalText(current.actor.login)} would ${mode === "merge" ? "merge into" : "queue for"} ${current.snapshot.revision.target_ref} with ${METHOD_LABEL[method].toLowerCase()}.`}</PlainText>
            <PlainText mono>{`Head ${current.snapshot.revision.head_sha}`}</PlainText>
            <PlainText>
              {current.snapshot.requirements.complete
                ? `${current.snapshot.required_approvals} required approvals, ${current.snapshot.requirements.checks.length} required checks.`
                : "Required protections and checks are unknown. Preview again."}
            </PlainText>
            {current.blockers.map((blocker) => (
              <Notice key={blocker} tone="warn" title="Blocked" detail={approvalText(blocker)} />
            ))}
            {ready ? (
              <Button
                label="Request approval to merge"
                disabled={unavailable || preparing}
                busy={preparing}
                onPress={request}
                testID="taskReview.merge.request"
              />
            ) : null}
            <AppText variant="caption" tone="muted">
              {
                "A preview never merges anything. If the head or protections change before it's sent, the forge refuses it."
              }
            </AppText>
          </View>
        ) : null}
        <ErrorNotice
          error={error ?? prepareError}
          title="Not prepared"
          testID="taskReview.merge.error"
        />
      </Panel>
    ),
  };
}
