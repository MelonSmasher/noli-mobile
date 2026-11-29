import type { ChangeRequest, GitRemote } from "@melonsmasher/noli-contracts";
import type { ContextReference } from "@melonsmasher/noli-presentation/composer";
import { LegendList, type LegendListRef, type ViewToken } from "@legendapp/list/react-native";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Alert, Linking, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useInbox, useServer, useThread } from "../../data";
import type { ThreadParams } from "../../screens/ThreadScreen";
import { NotPairedState } from "../../screens/NotPairedState";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ContextMenu, type ContextMenuItem } from "../../ui/ContextMenu";
import { EmptyState } from "../../ui/EmptyState";
import { playHaptic } from "../../ui/haptics";
import { IconButton } from "../../ui/IconButton";
import { SPACE } from "../../ui/metrics";
import { MonoMeta } from "../../ui/MonoMeta";
import { Notice } from "../../ui/Notice";
import { MENU_IMAGES } from "../../ui/menu-images";
import { Screen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { useComposerInsert } from "../composer";
import { failureOf } from "../tasks/client";
import { useTasksClient } from "../tasks/hooks";
import { tasksAvailable } from "../tasks/model/project";
import {
  checkOutcome,
  commit,
  push,
  refreshReviews,
  unlinkReview,
  type ActionState,
} from "./actions";
import { FileHeader, HunkRow, LineRow, NoticeRow, type LineSelection } from "./DiffRows";
import { diffVersion, Store, type DiffOwner, type WorkspaceFeed } from "./feed";
import { useDiffEntries, useGitAction, useWorkspaceFeed, useWorkspaceView } from "./hooks";
import { fileRender, LIST_TUNING, listModel, loadedDigest, type ListItem } from "./list";
import { FRAME_CLOCK, landOnKey, NO_SCROLL } from "./jump";
import {
  commitGate,
  fileStat,
  hunkReference,
  pushGate,
  pushPlan,
  pushRemote,
  reviewGate,
  reviewKey,
  reviewReference,
  selectionReference,
  type DiffRow,
  type Gate,
  type GateInput,
} from "./model";
import { NO_HEAD, resolvedReview, reviewProject } from "./linked-review";
import { Overview, type Gates } from "./Overview";

export type GitMenuId = "branch" | "commit" | "push" | "review";

/**
 * The Changes header's Git menu (T3 `threadGitMenuDefinition`,
 * ThreadGitControls 512-556; Commit, Push and Create review moved
 * here from the list): the branch and how far it is from its
 * upstream, shown and not chosen, then each action with why it is
 * unavailable when it is. The running action says so in place of its
 * description.
 */
export function gitMenuItems(
  gates: Gates,
  git: GateInput["git"],
  action: ActionState | null,
): ContextMenuItem<GitMenuId>[] {
  const running = action?.status === "running" ? action : null;
  // The running action names itself ("Committing on Studio"); its own busy
  // gate would only say another action runs. It stays disabled by its gate.
  const describe = (gate: Gate, kind: ActionState["kind"], idle: string) =>
    running?.kind === kind ? running.label : (gate ?? idle);
  return [
    {
      id: "branch",
      title: git?.branch ?? "Detached HEAD",
      subtitle: !git?.upstream
        ? "Not published"
        : git.ahead || git.behind
          ? `↑${git.ahead} ↓${git.behind} · ${git.upstream}`
          : `Up to date with ${git.upstream}`,
      image: MENU_IMAGES.branch,
      disabled: true,
    },
    {
      id: "commit",
      title: "Commit…",
      subtitle: describe(gates.commit, "commit", "Commit locally; does not push"),
      image: MENU_IMAGES.commit,
      disabled: !!gates.commit,
    },
    {
      id: "push",
      title: "Push…",
      subtitle: describe(gates.push, "push", "Send this branch's commits to its remote"),
      image: MENU_IMAGES.push,
      disabled: !!gates.push,
    },
    {
      id: "review",
      title: "Create review…",
      subtitle: gates.review ?? "Open a merge or pull request for this branch",
      image: MENU_IMAGES.review,
      disabled: !!gates.review,
    },
  ];
}

/*
 * Changes: the thread's remote workspace, matching desktop's
 * ChangesView in function. One list holds every changed file under a sticky
 * header, with its diff fetched when the file first scrolls into view; the
 * Files sheet jumps to a file; viewed files fold. A hunk's gutter button, or
 * lines selected by tapping them, become a review chip in the thread's draft
 * and nothing is sent.
 *
 * The list reads one change set: the files, their diffs and how to load one.
 * Today that is the working tree against HEAD (the workspace stream); a
 * per-turn change set (MelonSmasher/noli#122 checkpoints) is another
 * source for the same list, chosen in the header, without changing the rows
 * below.
 */

/** Diffs fetched ahead when the list first shows files. */
const PREFETCH_FILES = 3;

export function ChangesScreen({ route }: StaticScreenProps<ThreadParams>) {
  const { machine, thread } = route.params;
  const server = useServer(machine);
  if (!server) {
    return (
      <Screen centred testID="changes.screen">
        <NotPairedState machine={machine} subject="its changes" testID="changes.unavailable" />
      </Screen>
    );
  }
  return (
    <PairedChanges
      machine={machine}
      thread={thread}
      label={server.label}
      online={server.online}
      lastFeatures={server.lastFeatures}
    />
  );
}

function PairedChanges({
  machine,
  thread,
  label,
  online,
  lastFeatures: features,
}: {
  readonly machine: string;
  readonly thread: string;
  readonly label: string;
  readonly online: boolean;
  /**
   * What the machine granted when last connected: whether a linked review is
   * one Tasks opens stays known while it is away (its items are then disabled).
   */
  readonly lastFeatures: readonly string[];
}) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const feed = useWorkspaceFeed(machine, thread, { enabled: focused });
  const view = useWorkspaceView(feed);
  const diffs = useDiffEntries(feed);
  const action = useGitAction(feed);
  const window = useThread(machine, thread, { enabled: focused });
  const summary = window.thread;
  const insert = useComposerInsert(machine, thread, null);
  const selection = useMemo(() => new Store<LineSelection | null>(null), []);
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({});
  const list = useRef<LegendListRef>(null);

  const files = view.workspace?.changes ?? null;
  const git = view.git;
  const readOnly = summary?.state === "archived";
  const isGit = git?.is_git ?? !!summary?.git;
  const model = useMemo(
    () => listModel({ files: files ?? [], diffs, viewed: view.viewed, expanded }),
    [files, diffs, view.viewed, expanded],
  );

  const gateInput: GateInput = {
    online,
    thread: summary,
    workspace: view.workspace,
    git,
    busy: action?.status === "running",
  };
  const gates = {
    commit: commitGate(gateInput, label),
    push: pushGate(gateInput, label),
    review: reviewGate(gateInput, label),
  };

  const gitMenu = isGit && !readOnly;
  const menu = useMemo(
    () => gitMenuItems(gates, git, action),
    // gates is rebuilt every render; its three reasons are the dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gates.commit, gates.push, gates.review, git, action],
  );

  // The first few files load straight away; the rest as they scroll into view.
  useEffect(() => {
    for (const file of (files ?? []).slice(0, PREFETCH_FILES)) feed.requestDiff(file.path);
  }, [feed, files]);

  // The Files sheet asks for a file: unfold it, load it, and once the list
  // has rendered with it unfolded, scroll to its header and hold it there
  // while the rows around it are measured.
  const [jumpTo, setJumpTo] = useState<{ readonly path: string; readonly id: number } | null>(null);
  const jumpId = useRef(0);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  useEffect(
    () =>
      feed.jump.subscribe(() => {
        const path = feed.jump.get();
        if (!path) return;
        feed.jump.set(null);
        setExpanded((current) => ({ ...current, [path]: true }));
        feed.requestDiff(path);
        setJumpNotice(null);
        setJumpTo({ path, id: ++jumpId.current });
      }),
    [feed],
  );
  /** The latest jump that began scrolling, and the one still running (0 when none). */
  const started = useRef(0);
  const running = useRef(0);
  /** Height of the list header (the overview): rows start below it. */
  const headerHeight = useRef(0);
  /**
   * The file header kept in place while rows above it change (LegendList's
   * maintainVisibleContentPosition, as ConversationFeed anchors its turns).
   * Set when a jump starts. A jump that lands keeps it, so the file you
   * jumped to stays put while diffs above it load or are evicted, until your
   * first drag, leaving the screen, a thread change or another jump. A jump
   * that times out, loses its file or is cancelled releases it.
   */
  const anchorRef = useRef<string | null>(null);
  // Stable: with no anchor no row passes, so the list adjusts nothing.
  const maintainPosition = useMemo(
    () => ({
      data: true,
      size: true,
      shouldRestorePosition: (item: ListItem) => item.key === anchorRef.current,
    }),
    [],
  );
  /** The running jump's diff requests, and the token it made them under. */
  const jumpRequests = useRef<{ readonly owner: DiffOwner; readonly paths: readonly string[] }>({
    owner: {},
    paths: [],
  });
  /**
   * Ends the running jump for good: its loop stops at its next check, a
   * scroll LegendList still has queued for it is dropped before it runs, the
   * diff requests it queued are dropped, and its anchor is released.
   */
  const runningList = useRef<LegendListRef | null>(null);
  const cancelJump = useCallback(() => {
    jumpId.current++;
    anchorRef.current = null;
    feed.cancelDiffs(jumpRequests.current.paths, jumpRequests.current.owner);
    jumpRequests.current = { owner: {}, paths: [] };
    if (!running.current) return;
    running.current = 0;
    // The handle the jump scrolls: on unmount the list's ref is already detached.
    void runningList.current?.scrollToItem({ item: NO_SCROLL, animated: false });
    runningList.current = null;
  }, [feed]);
  useEffect(() => {
    if (!jumpTo || started.current === jumpTo.id || jumpId.current !== jumpTo.id || !list.current)
      return;
    if (!model.headerIndex.has(jumpTo.path)) return;
    // Once per jump: later list changes (its diffs arriving) don't restart it.
    const id = jumpTo.id;
    const path = jumpTo.path;
    started.current = id;
    running.current = id;
    const handle = list.current;
    runningList.current = handle;
    anchorRef.current = `f:${path}`;
    // Lazy loading stays lazy: only the target and the files right around it,
    // which share the screen with it once it lands. The rest load as usual
    // when they scroll into view.
    const paths = (feed.view.get().workspace?.changes ?? []).map((file) => file.path);
    const at = paths.indexOf(path);
    const owner: DiffOwner = {};
    jumpRequests.current = {
      owner,
      paths: [paths[at - 1], path, paths[at + 1]].filter(
        (neighbour): neighbour is string => neighbour !== undefined,
      ),
    };
    // Under the jump's own token: cancelling it never drops a request the list also made.
    for (const neighbour of jumpRequests.current.paths) feed.requestDiff(neighbour, false, owner);
    const target = {
      scrollToIndex: (params: { index: number; animated?: boolean; viewPosition?: number }) =>
        jumpId.current === id ? handle.scrollToIndex(params) : Promise.resolve(),
      getState: () => handle.getState(),
      startOffset: () => headerHeight.current,
    };
    const requested = [...jumpRequests.current.paths];
    // Only "loading" waits: an evicted or failed file is no reason to hold on.
    const busy = () => requested.some((file) => feed.diffs.get().get(file)?.state === "loading");
    void landOnKey(target, `f:${path}`, FRAME_CLOCK, () => jumpId.current === id, busy).then(
      (outcome) => {
        if (running.current === id) running.current = 0;
        if (jumpId.current !== id) return;
        if (outcome === "landed") {
          // The jump is done; its requests now belong to nobody special.
          jumpRequests.current = { owner: {}, paths: [] };
          // A landed jump keeps its anchor (see anchorRef).
          return;
        }
        // Timed out or the file left the list: nothing to hold on to.
        anchorRef.current = null;
        feed.cancelDiffs(jumpRequests.current.paths, jumpRequests.current.owner);
        jumpRequests.current = { owner: {}, paths: [] };
        if (outcome === "timeout")
          setJumpNotice(`Couldn't reach ${path.split("/").at(-1)}; scroll to it or try again.`);
      },
    );
  }, [feed, jumpTo, model.headerIndex]);
  // Leaving the screen, losing focus or changing thread ends a jump; its own diffs arriving don't.
  useEffect(() => cancelJump, [cancelJump, feed]);
  useEffect(() => {
    if (!focused) cancelJump();
  }, [focused, cancelJump]);

  const onViewable = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<ListItem>[] }) => {
      for (const token of viewableItems) {
        const item = token.item;
        if (item?.type === "notice" && !item.retry) feed.requestDiff(item.path);
      }
    },
    [feed],
  );

  const toggle = useCallback(
    (path: string, open: boolean) => setExpanded((current) => ({ ...current, [path]: !open })),
    [],
  );

  const markViewed = useCallback(
    (path: string, viewed: boolean) => {
      playHaptic("selection");
      const file = feed.view.get().workspace?.changes.find((candidate) => candidate.path === path);
      if (!file) return;
      if (viewed) feed.setViewed(path, null);
      else {
        const digest = loadedDigest(feed.diffs.get().get(path));
        // What the mark was made on: the content digest, or for older peers the read time.
        const contentId = diffVersion(feed.view.get().workspace);
        feed.setViewed(path, { stat: fileStat(file), digest, ...(digest ? {} : { contentId }) });
      }
      // Marking folds the file; clearing unfolds it.
      setExpanded((current) => {
        const next = { ...current };
        delete next[path];
        return next;
      });
    },
    [feed],
  );

  const backToThread = useCallback(
    () => navigation.dispatch(StackActions.popTo("Thread", { machine, thread })),
    [navigation, machine, thread],
  );

  const addContext = useCallback(
    (reference: ContextReference) =>
      insert(reference).then(
        () => {
          selection.set(null);
          backToThread();
        },
        (error: unknown) =>
          Alert.alert("Not added", error instanceof Error ? error.message : String(error)),
      ),
    [insert, selection, backToThread],
  );

  const rowsOf = useCallback(
    (path: string): readonly DiffRow[] | null => {
      const entry = feed.diffs.get().get(path);
      if (entry?.state !== "loaded") return null;
      const { body } = fileRender(entry.diff, entry.version);
      return body.kind === "lines" ? body.rows : null;
    },
    [feed],
  );

  const insertHunk = useCallback(
    (path: string, index: number) => {
      const rows = rowsOf(path);
      if (rows)
        void addContext(
          hunkReference(rows, index, { machineId: machine, threadId: thread, path }, Date.now()),
        );
    },
    [rowsOf, addContext, machine, thread],
  );

  // A selection belongs to the diff it was made on: tapping needs a loaded
  // diff, and replacing that diff (new contents, a refetch) clears it.
  const tapLine = useCallback(
    (path: string, index: number) => {
      const entry = feed.diffs.get().get(path);
      if (entry?.state !== "loaded") return;
      const current = selection.get();
      if (!current || current.path !== path || current.digest !== entry.digest)
        selection.set({ path, first: index, last: index, digest: entry.digest });
      else if (current.first === index && current.last === index) selection.set(null);
      else selection.set({ ...current, last: index });
      playHaptic("selection");
    },
    [feed, selection],
  );
  useEffect(
    () =>
      feed.diffs.subscribe(() => {
        const current = selection.get();
        const entry = current && feed.diffs.get().get(current.path);
        if (current && (entry?.state !== "loaded" || entry.digest !== current.digest))
          selection.set(null);
      }),
    [feed, selection],
  );

  const insertSelection = useCallback(() => {
    const current = selection.get();
    const entry = current && feed.diffs.get().get(current.path);
    const rows = current && rowsOf(current.path);
    if (!current || !rows || entry?.state !== "loaded" || entry.digest !== current.digest) {
      selection.set(null);
      return;
    }
    void addContext(
      selectionReference(
        rows,
        current.first,
        current.last,
        { machineId: machine, threadId: thread, path: current.path },
        Date.now(),
      ),
    );
  }, [feed, selection, rowsOf, addContext, machine, thread]);

  const confirmCommit = useCallback(() => {
    if (!summary) return;
    // The revision the user is shown; a thread that moved before they accept is refused.
    const revision = summary.revision;
    const count = feed.view.get().workspace?.changes.length ?? 0;
    const branch = feed.view.get().git?.branch;
    Alert.alert(
      `Commit on ${label}?`,
      [
        `Thread: ${summary.title}`,
        `Branch: ${branch ?? "detached HEAD"}`,
        "",
        `If changes are already staged (for example from the desktop), only those are committed. Otherwise all ${count} changed ${count === 1 ? "file is" : "files are"} staged and committed.`,
        "",
        "AI-generated message; does not push.",
      ].join("\n"),
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Commit",
          onPress: () => void commit(feed, label, revision).then(() => hapticFor(feed)),
        },
      ],
    );
  }, [feed, label, summary]);

  const confirmPush = useCallback(
    (remote: GitRemote) => {
      const current = feed.view.get().git;
      if (!summary || !current) return;
      const plan = pushPlan(current, remote);
      // The server pushes the local branch to the same name on the remote.
      const destination = `${remote.name}/${plan.branch}`;
      Alert.alert(
        `Push ${plan.branch} to ${destination}?`,
        [
          `Machine: ${label}`,
          `Thread: ${summary.title}`,
          `Remote: ${remote.name} (${remote.push_url})`,
          plan.upstream === destination
            ? `Sends ${plan.ahead} ${plan.ahead === 1 ? "commit" : "commits"} to ${destination}.`
            : plan.upstream
              ? `Updates ${destination}. ${plan.branch} tracks ${plan.upstream}, so how many commits this sends isn't known here.`
              : `Publishes ${plan.branch} to ${destination} for the first time.`,
          "",
          "This sends commits off the machine.",
        ].join("\n"),
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Push",
            onPress: () => void push(feed, plan, summary).then(() => hapticFor(feed)),
          },
        ],
      );
    },
    [feed, label, summary],
  );

  const choosePush = useCallback(() => {
    const current = feed.view.get().git;
    if (!current) return;
    const remote = pushRemote(current);
    if (remote) {
      confirmPush(remote);
      return;
    }
    Alert.alert("Push to which remote?", `${current.branch} has no upstream yet.`, [
      ...current.remotes.map((candidate) => ({
        text: candidate.name,
        onPress: () => confirmPush(candidate),
      })),
      { text: "Cancel", style: "cancel" as const },
    ]);
  }, [feed, confirmPush]);

  const selectGit = useCallback(
    (id: GitMenuId) => {
      if (id === "commit") confirmCommit();
      else if (id === "push") choosePush();
      else if (id === "review") navigation.navigate("CreateReview", { machine, thread });
    },
    [confirmCommit, choosePush, navigation, machine, thread],
  );

  useLayoutEffect(() => {
    const ahead = git && (git.ahead || git.behind) ? `↑${git.ahead} ↓${git.behind}` : null;
    navigation.setOptions({
      headerTitle: () => (
        <View accessibilityRole="header">
          <AppText variant="headline" weight="heavy" numberOfLines={1}>
            Changes
          </AppText>
          <MonoMeta
            parts={[label, git?.branch ?? summary?.workspace.branch ?? null, ahead]}
            testID="changes.subtitle"
          />
        </View>
      ),
      // T3's review header (ReviewSheet 93-153): the Git menu, then the files.
      headerRight: () => (
        <View style={styles.headerButtons}>
          {gitMenu ? (
            <ContextMenu
              trigger="press"
              title="Git"
              items={menu}
              onSelect={selectGit}
              testID="changes.git"
            >
              {(open) => (
                <IconButton
                  icon="git"
                  accessibilityLabel="Git actions"
                  onPress={open}
                  testID="changes.gitButton"
                />
              )}
            </ContextMenu>
          ) : null}
          <IconButton
            icon="files"
            accessibilityLabel="Changed files"
            disabled={!files?.length}
            onPress={() => navigation.navigate("ChangesFiles", { machine, thread })}
            testID="changes.files"
          />
        </View>
      ),
    });
  }, [
    navigation,
    label,
    git,
    summary?.workspace.branch,
    files?.length,
    machine,
    thread,
    gitMenu,
    menu,
    selectGit,
  ]);

  const confirmUnlink = useCallback(
    (change: ChangeRequest) => {
      if (!summary) return;
      const reference = reviewReference(change);
      Alert.alert(
        `Unlink ${reference}?`,
        `${change.title}\n${change.repository} on ${change.host}\n\nThe review stays on the forge; this thread stops tracking it.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Unlink",
            style: "destructive",
            onPress: () => void unlinkReview(feed, change, summary),
          },
        ],
      );
    },
    [feed, summary],
  );

  // A linked review opens in Tasks when the thread's project is a Tasks
  // project for the review's repository; the inbox (which lists the
  // projects) is read only while the screen shows linked reviews of a
  // machine that offers Tasks.
  const tasks = useTasksClient();
  const linked = (summary?.changes.length ?? 0) > 0 && tasksAvailable(features);
  const inbox = useInbox(machine, { enabled: focused && linked });
  const project = inbox.projects.find((entry) => entry.id === summary?.project_id) ?? null;
  const inTasks = useCallback(
    (change: ChangeRequest) => reviewProject(change, project, features) !== null,
    [project, features],
  );
  const [opening, setOpening] = useState<string | null>(null);
  const openingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const openWeb = useCallback((change: ChangeRequest) => {
    // The canonical web URL, opened by the system; never interpreted here.
    void Linking.openURL(change.url).catch((error: unknown) =>
      Alert.alert(
        "Couldn't open the review",
        error instanceof Error ? error.message : String(error),
      ),
    );
  }, []);

  /**
   * Resolves the linked review on the machine (`forge.resources
   * resolve_review`, as desktop does), checks it is that review in the
   * project's repository, then opens its Tasks Review or CI screen. Nothing
   * opens if the screen went away meanwhile.
   */
  const openInTasks = useCallback(
    (change: ChangeRequest, target: "review" | "ci") => {
      const known = reviewProject(change, project, features);
      if (!known || !online || openingRef.current) return;
      openingRef.current = true;
      setOpening(reviewKey(change));
      void tasks
        .read(machine, {
          command: "forge.resources",
          thread_id: thread,
          request: { action: "resolve_review", number: String(change.number) },
        })
        .then((response) => {
          const review = resolvedReview(change, known.repository, response);
          if (!mounted.current || !navigation.isFocused()) return;
          const handle = JSON.stringify(review.handle);
          if (target === "review") {
            navigation.navigate("TaskReview", {
              machine,
              project: known.project.id,
              number: String(change.number),
              handle,
            });
            return;
          }
          if (!review.headSha) throw new Error(NO_HEAD);
          navigation.navigate("TaskCi", {
            machine,
            project: known.project.id,
            sha: review.headSha,
            ref: review.headRef,
            review: handle,
          });
        })
        .catch((cause: unknown) => {
          if (!mounted.current) return;
          Alert.alert(
            target === "review" ? "Couldn't open the review" : "Couldn't open its CI",
            failureOf(cause).message,
          );
        })
        .finally(() => {
          openingRef.current = false;
          if (mounted.current) setOpening(null);
        });
    },
    [features, machine, navigation, online, project, tasks, thread],
  );

  const openReview = useCallback(
    (change: ChangeRequest) =>
      reviewProject(change, project, features) ? openInTasks(change, "review") : openWeb(change),
    [features, openInTasks, openWeb, project],
  );

  const renderItem = useCallback(
    ({ item }: { item: ListItem }) => {
      switch (item.type) {
        case "file":
          return (
            <FileHeader
              file={item.file}
              expanded={item.expanded}
              viewed={item.viewed}
              onToggle={() => toggle(item.file.path, item.expanded)}
              onViewed={() => markViewed(item.file.path, item.viewed)}
            />
          );
        case "hunk":
          return (
            <HunkRow
              path={item.path}
              row={item.row}
              index={item.index}
              onInsert={insertHunk}
              canInsert
            />
          );
        case "line":
          return (
            <LineRow
              path={item.path}
              row={item.row}
              index={item.index}
              digits={item.digits}
              plan={item.plan}
              selection={selection}
              onTap={tapLine}
            />
          );
        case "notice":
          return (
            <NoticeRow
              path={item.path}
              title={item.title}
              detail={item.detail}
              {...(item.retry ? { onRetry: () => feed.requestDiff(item.path, true) } : {})}
            />
          );
      }
    },
    [toggle, markViewed, insertHunk, selection, tapLine, feed],
  );

  const overview = (
    <Overview
      machine={label}
      online={online}
      savedMs={view.source === "cache" ? view.savedMs : null}
      files={files}
      git={isGit && !readOnly}
      gates={gates}
      action={action}
      changes={summary?.changes ?? []}
      onCommit={confirmCommit}
      onCheck={() => void checkOutcome(feed, label)}
      onOpenReview={openReview}
      onOpenChecks={(change) => openInTasks(change, "ci")}
      onOpenWeb={openWeb}
      inTasks={inTasks}
      opening={opening}
      onRefreshReviews={() => void refreshReviews(feed)}
      onUnlink={confirmUnlink}
    />
  );

  const empty = emptyState(
    view.workspace !== null,
    view.source,
    online,
    readOnly,
    git?.is_git === false,
    view.error,
    label,
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.screen }]} testID="changes.screen">
      <LegendList
        ref={list}
        data={model.items}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.type}
        renderItem={renderItem}
        {...LIST_TUNING}
        stickyHeaderIndices={[...model.sticky]}
        maintainVisibleContentPosition={maintainPosition}
        onViewableItemsChanged={onViewable}
        // The user taking over ends a jump for good; it never resumes on release.
        onScrollBeginDrag={cancelJump}
        ListHeaderComponent={
          <View
            onLayout={(event) => {
              headerHeight.current = event.nativeEvent.layout.height;
            }}
            testID="changes.listHeader"
          >
            {overview}
          </View>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <EmptyState title={empty.title} detail={empty.detail} testID="changes.empty" />
          </View>
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + SPACE.xl * 2 }}
        testID="changes.list"
      />
      {/* Over the list, not in it: after a far jump the list header is offscreen. */}
      {jumpNotice ? (
        <View style={styles.jumpNotice} pointerEvents="box-none">
          <Notice
            tone="warn"
            title={jumpNotice}
            onPress={() => setJumpNotice(null)}
            testID="changes.jumpNotice"
          />
        </View>
      ) : null}
      <SelectionBar selection={selection} bottom={insets.bottom} onAdd={insertSelection} />
    </View>
  );
}

/** Success or failure felt when a confirmed action settles. */
function hapticFor(feed: WorkspaceFeed): void {
  const status = feed.action.get()?.status;
  if (status === "done" || status === "waiting") playHaptic("gitActionSucceeded");
  else if (status === "failed") playHaptic("gitActionFailed");
}

function emptyState(
  loaded: boolean,
  source: "none" | "cache" | "live",
  online: boolean,
  readOnly: boolean,
  notGit: boolean,
  error: string | null,
  machine: string,
): { title: string; detail: string } {
  if (loaded && notGit)
    return { title: "Not a Git repository", detail: "This workspace isn't tracked by Git." };
  if (loaded) return { title: "No uncommitted changes", detail: "This workspace is clean." };
  if (readOnly)
    return {
      title: "Changes unavailable",
      detail: "Archived threads don't track workspace changes.",
    };
  if (!online)
    return {
      title: "Changes unavailable",
      detail: `${machine} is offline and this phone has no saved copy.`,
    };
  if (error && source === "none") return { title: "Couldn't load changes", detail: error };
  return { title: "Loading changes…", detail: `Reading the workspace on ${machine}.` };
}

/** Bottom bar while lines are selected: add them to the message, or clear. */
function SelectionBar({
  selection,
  bottom,
  onAdd,
}: {
  readonly selection: Store<LineSelection | null>;
  readonly bottom: number;
  readonly onAdd: () => void;
}) {
  const { colors } = useTheme();
  const current = useSyncExternalStore(selection.subscribe, selection.get);
  if (!current) return null;
  const count = Math.abs(current.last - current.first) + 1;
  return (
    <View
      style={[
        styles.bar,
        { bottom: bottom + SPACE.sm, backgroundColor: colors.card, borderColor: colors.border },
      ]}
      testID="changes.selection"
    >
      <AppText variant="footnote" weight="semibold" numberOfLines={1} style={styles.barText}>
        {`${count} ${count === 1 ? "line" : "lines"} of ${current.path.split("/").at(-1)}`}
      </AppText>
      <Button
        label="Clear"
        tone="neutral"
        onPress={() => selection.set(null)}
        testID="changes.selection.clear"
      />
      <Button label="Add to message" onPress={onAdd} testID="changes.selection.add" />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  headerButtons: { flexDirection: "row", alignItems: "center" },
  empty: { paddingTop: SPACE.xl, paddingHorizontal: SPACE.md },
  jumpNotice: { position: "absolute", top: SPACE.sm, left: SPACE.md, right: SPACE.md },
  bar: {
    position: "absolute",
    left: SPACE.md,
    right: SPACE.md,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    padding: SPACE.sm,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  barText: { flex: 1 },
});
