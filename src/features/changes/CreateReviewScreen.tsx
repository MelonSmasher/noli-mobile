import type { RepositoryIdentity, WorkspaceGitState } from "@melonsmasher/noli-contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Switch, TextInput, View } from "react-native";

import { useAppData, useServer, useServerInfo, useThread } from "../../data";
import { NotPairedState } from "../../screens/NotPairedState";
import type { ThreadParams } from "../../screens/ThreadScreen";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ContextMenu } from "../../ui/ContextMenu";
import { ListRowLayout } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { SheetScreen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { errorOf, requestReview } from "./actions";
import { useGitAction, useWorkspaceFeed, useWorkspaceView } from "./hooks";
import { reviewGate } from "./model";

type AccountState = "checking" | "ready" | "required" | "unknown";

/** Repositories a review can target: the workspace's target, then any other forge remote (desktop CreateReviewDialog). */
export function reviewTargets(git: WorkspaceGitState): RepositoryIdentity[] {
  const identities: RepositoryIdentity[] = [];
  if (git.target) identities.push(git.target);
  for (const remote of git.remotes) {
    const identity = remote.identity;
    if (identity?.forge && !identities.some((known) => known.remote === identity.remote))
      identities.push(identity);
  }
  return identities;
}

/** The head remote desktop starts with: the only one, else the upstream's, else the first. */
export function defaultHeadRemote(git: WorkspaceGitState): string {
  if (git.remotes.length === 1) return git.remotes[0]!.name;
  return git.upstream?.split("/")[0] ?? git.remotes[0]?.name ?? "";
}

/**
 * Create review (desktop CreateReviewDialog): explicit head remote, target
 * repository and target branch; a draft by default; publishing the branch is
 * its own opt-in. "Request approval" prepares the review; the approval is
 * decided in the thread and only then does the forge create anything, so
 * this sheet never reports a created review.
 */
export function CreateReviewScreen({ route }: StaticScreenProps<ThreadParams>) {
  const { machine, thread } = route.params;
  const navigation = useNavigation();
  const server = useServer(machine);
  if (!server) {
    return (
      <SheetScreen
        title="Create review"
        onClose={() => navigation.goBack()}
        centred
        testID="createReview.sheet"
      >
        <NotPairedState machine={machine} subject="its reviews" testID="createReview.unavailable" />
      </SheetScreen>
    );
  }
  return (
    <CreateReviewForm
      machine={machine}
      thread={thread}
      label={server.label}
      online={server.online}
    />
  );
}

function CreateReviewForm({
  machine,
  thread,
  label,
  online,
}: {
  readonly machine: string;
  readonly thread: string;
  readonly label: string;
  readonly online: boolean;
}) {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const data = useAppData();
  const feed = useWorkspaceFeed(machine, thread);
  const view = useWorkspaceView(feed);
  const action = useGitAction(feed);
  const summary = useThread(machine, thread).thread;
  const info = useServerInfo(machine).info;

  // The repository is read again first, so the form starts from current Git facts.
  const [initial, setInitial] = useState<WorkspaceGitState | null>(null);
  const [reading, setReading] = useState(true);
  useEffect(() => {
    let live = true;
    void feed.readGit(true).then(() => {
      if (!live) return;
      setInitial(feed.view.get().git);
      setReading(false);
    });
    return () => {
      live = false;
    };
  }, [feed]);

  const [title, setTitle] = useState(summary?.title ?? "");
  const [body, setBody] = useState("");
  const [base, setBase] = useState<string | null>(null);
  const [headRemote, setHeadRemote] = useState<string | null>(null);
  const [targetRemote, setTargetRemote] = useState<string | null>(null);
  const [draft, setDraft] = useState(true);
  const [publish, setPublish] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const targets = useMemo(() => (initial ? reviewTargets(initial) : []), [initial]);
  const headName = headRemote ?? (initial ? defaultHeadRemote(initial) : "");
  const head = initial?.remotes.find((remote) => remote.name === headName) ?? null;
  const target =
    targets.length === 1
      ? targets[0]!
      : (targets.find(
          (identity) => identity.remote === (targetRemote ?? initial?.target?.remote),
        ) ?? null);
  const baseBranch = base ?? initial?.default_branch ?? "";

  // The acting forge account must be ready for the target repository. A check
  // answers for one repository and one publication of the server's accounts.
  const repository =
    target?.origin && target.stable ? { origin: target.origin, id: target.stable } : null;
  const forges = info?.forges;
  const stamp = repository ? JSON.stringify([repository, forges ?? null]) : null;
  const [checked, setChecked] = useState<{
    stamp: string;
    state: AccountState;
    notice: string;
  } | null>(null);
  useEffect(() => {
    if (!online || reading || !repository || !stamp) return;
    let live = true;
    data
      .call(machine, {
        command: { command: "forge", request: { op: "cache_context", repository } },
      })
      .then((result) => {
        if (!live) return;
        if (result.command !== "forge" || result.result.op !== "cache_context")
          throw new Error("The acting account is unavailable.");
        const context = result.result.result;
        const found = forges
          ?.find((connection) => connection.origin.id === repository.origin)
          ?.accounts.find(
            (candidate) =>
              candidate.id === context.account &&
              candidate.authorization_generation === context.authorization_generation,
          );
        setChecked(
          found?.state === "ready"
            ? { stamp, state: "ready", notice: "" }
            : found
              ? {
                  stamp,
                  state: "required",
                  notice: "Choose or reconnect the acting forge account on the machine.",
                }
              : {
                  stamp,
                  state: "unknown",
                  notice: "Acting account details are unavailable. Reopen this sheet to try again.",
                },
        );
      })
      .catch((cause: unknown) => {
        if (!live) return;
        const { code } = errorOf(cause);
        setChecked(
          code === "forge_actor_missing"
            ? {
                stamp,
                state: "required",
                notice: "Choose or reconnect the acting forge account on the machine.",
              }
            : {
                stamp,
                state: "unknown",
                notice: "Couldn't check the acting account. Reopen this sheet to try again.",
              },
        );
      });
    return () => {
      live = false;
    };
    // `repository` and `forges` are captured by `stamp`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, machine, online, reading, stamp]);
  const account: { state: AccountState; notice: string } = !repository
    ? {
        state: "required",
        notice: "Connect this repository to a forge account on the machine first.",
      }
    : checked?.stamp === stamp
      ? checked
      : { state: "checking", notice: "" };

  const gate = reviewGate(
    {
      online,
      thread: summary,
      workspace: view.workspace,
      git: view.git,
      busy: action?.status === "running",
    },
    label,
  );
  const missing = !initial?.branch
    ? "HEAD is detached. Check out a branch on the machine first."
    : !initial.has_commits
      ? "Create a commit on this branch before preparing a review."
      : !head
        ? "Choose the remote the branch is pushed to."
        : !target
          ? "Choose the repository the review targets."
          : null;
  const ready =
    !gate &&
    !missing &&
    !reading &&
    !submitting &&
    account.state === "ready" &&
    !!title.trim() &&
    !!baseBranch.trim();
  const noun = target?.forge === "github" ? "pull request" : "merge request";

  async function submit() {
    if (!ready || !summary || !initial?.branch || !head || !target) return;
    setSubmitting(true);
    setError(null);
    const outcome = await requestReview(
      feed,
      {
        title: title.trim(),
        body,
        base: baseBranch.trim(),
        draft,
        publish,
        head,
        target,
        branch: initial.branch,
        upstream: initial.upstream ?? null,
      },
      summary,
    );
    setSubmitting(false);
    // The approval waits in the thread: go there to decide it.
    if (outcome.prepared) navigation.dispatch(StackActions.popTo("Thread", { machine, thread }));
    else
      setError(
        outcome.error ?? "Review approval was not prepared. Refresh the repository and try again.",
      );
  }

  const input = [
    styles.input,
    { color: colors.text, backgroundColor: colors.card, borderColor: colors.border },
  ];
  return (
    <SheetScreen
      title="Create review"
      onClose={() => navigation.goBack()}
      testID="createReview.sheet"
    >
      <AppText variant="footnote" tone="muted" testID="createReview.context">
        {`${initial?.branch ?? (reading ? "Reading the repository…" : "Detached HEAD")} · ${label} · ${summary?.title ?? thread}`}
      </AppText>
      {gate ? (
        <Notice tone="warn" title="Unavailable" detail={gate} testID="createReview.gate" />
      ) : null}
      {!reading && missing && !gate ? (
        <Notice tone="info" title="Not ready" detail={missing} testID="createReview.missing" />
      ) : null}
      <View style={styles.field}>
        <AppText variant="label" weight="semibold">
          Title
        </AppText>
        <TextInput
          value={title}
          onChangeText={setTitle}
          editable={!submitting}
          style={input}
          accessibilityLabel="Title"
          testID="createReview.title"
        />
      </View>
      <View style={styles.field}>
        <AppText variant="label" weight="semibold">
          Description
        </AppText>
        <TextInput
          value={body}
          onChangeText={setBody}
          editable={!submitting}
          multiline
          style={[input, styles.body]}
          accessibilityLabel="Description"
          testID="createReview.body"
        />
      </View>
      <ListSection title="Destination">
        {initial && initial.remotes.length > 1 ? (
          <ContextMenu
            trigger="press"
            title="Head remote"
            items={initial.remotes.map((remote) => ({
              id: remote.name,
              title: remote.name,
              subtitle: remote.push_url,
              checked: remote.name === headName,
            }))}
            onSelect={setHeadRemote}
            testID="createReview.head"
          >
            <ListRowLayout label="Head remote" detail={headName} />
          </ContextMenu>
        ) : (
          <ListRowLayout label="Head remote" detail={headName || "None"} />
        )}
        {targets.length > 1 ? (
          <ContextMenu
            trigger="press"
            title="Target repository"
            items={targets.map((identity) => ({
              id: identity.remote,
              title: identity.path,
              subtitle: identity.remote,
              checked: identity.remote === target?.remote,
            }))}
            onSelect={setTargetRemote}
            testID="createReview.target"
          >
            <ListRowLayout label="Target repository" detail={target ? target.path : "Choose"} />
          </ContextMenu>
        ) : (
          <ListRowLayout
            label="Target repository"
            detail={target ? `${target.path} (${target.host})` : "None"}
          />
        )}
      </ListSection>
      <View style={styles.field}>
        <AppText variant="label" weight="semibold">
          Target branch
        </AppText>
        <TextInput
          value={baseBranch}
          onChangeText={setBase}
          editable={!submitting}
          autoCapitalize="none"
          autoCorrect={false}
          style={input}
          accessibilityLabel="Target branch"
          testID="createReview.base"
        />
      </View>
      <ListSection>
        <ListRowLayout
          label="Create as draft"
          accessory={
            <Switch
              value={draft}
              onValueChange={setDraft}
              disabled={submitting}
              accessibilityLabel="Create as draft"
              testID="createReview.draft"
            />
          }
        />
        <ListRowLayout
          label="Publish this branch first"
          {...(publish && head
            ? {
                description: `Git will push ${initial?.branch ?? "the branch"} to ${head.push_url}. The review still needs your approval.`,
              }
            : {})}
          accessory={
            <Switch
              value={publish}
              onValueChange={setPublish}
              disabled={submitting}
              accessibilityLabel="Publish this branch first"
              testID="createReview.publish"
            />
          }
        />
      </ListSection>
      {account.state !== "ready" && account.notice ? (
        <Notice
          tone="warn"
          title="Forge account"
          detail={account.notice}
          testID="createReview.account"
        />
      ) : null}
      {error ? (
        <Notice tone="bad" title="Not requested" detail={error} testID="createReview.error" />
      ) : null}
      <AppText variant="caption" tone="muted">
        {`Nothing is created yet: you approve the ${noun} in the thread first.`}
      </AppText>
      <Button
        label={submitting ? "Preparing…" : "Request approval"}
        onPress={() => void submit()}
        disabled={!ready}
        busy={submitting}
        testID="createReview.submit"
      />
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  field: { gap: SPACE.xxs },
  input: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xs,
    fontSize: 16,
  },
  body: { minHeight: 110, textAlignVertical: "top" },
});
