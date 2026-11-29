import type { ProjectBranches } from "@melonsmasher/noli-contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { useAppData, useInbox, useServer, useServerInfo } from "../../data";
import { useRouteVisible } from "../../navigation/useRouteVisible";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ContextMenu } from "../../ui/ContextMenu";
import { ListRow } from "../../ui/ListRow";
import { ListSection } from "../../ui/ListSection";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { Screen } from "../../ui/Screen";
import { DraftComposer, DraftSessionControls, useDraftSession } from "../composer";
import { ProjectIcon } from "../projects/ProjectIcon";
import { useNow } from "../inbox/useNow";
import { useMachineSettings, useRead } from "./hooks";
import { defaultWorktree, newThreadProfile, threadsCreateCommand } from "./model/create";
import { machineAvailability } from "./model/machines";
import {
  newThreadKey,
  NewThreadFlow,
  type FirstMessage,
  type HeldCreate,
} from "./model/new-thread-flow";
import { describeFailure, resultOf } from "./model/outcome";
import { FormField, ToggleRow } from "./parts";

export type { FirstMessage } from "./model/new-thread-flow";

export interface NewThreadDraftParams extends Record<string, unknown> {
  readonly machine: string;
  /** Absent for a projectless thread. */
  readonly project?: string;
}

const CHECKOUT_HEAD = "head";

/** Why an earlier create of this draft holds the next one, and the way on. */
function heldCreateNotice(held: HeldCreate, machine: string) {
  switch (held.kind) {
    case "unknown":
      return {
        title: `Your earlier send may still be creating a thread on ${machine}.`,
        detail:
          "Noli checks with the machine before creating another, so the message isn't sent twice.",
        action: "Check again",
      };
    case "pruned":
      return {
        title: `A thread was created on ${machine} for this message, but its details are no longer available.`,
        detail: "Find it on Home, or create another thread for this message.",
        action: "Create another thread",
      };
    case "not_received":
      return {
        title: `Your earlier send never reached ${machine}.`,
        detail: "No thread was created. Your message is kept.",
        action: "Create thread",
      };
    case "uncertain":
      return {
        title: `${machine} was reset; your earlier send may or may not have created a thread.`,
        detail: "Check Home before creating another.",
        action: "Create anyway",
      };
  }
}

/**
 * New thread, step 3: composer-first. Worktree and base (Git projects) and
 * an optional title above; below, the Noli composer (`DraftComposer`) with
 * the session controls of the thread to be: model, effort, approval, context
 * and Prewalk, defaulting from the machine's profile and model catalog
 * (desktop `beginChat`). Creation is lazy as on desktop: the first Send runs
 * `threads.create` with those settings, moves the draft to the new thread
 * and sends it (`NewThreadFlow`). After the move the composer follows the
 * thread's draft, so a refused or uncertain send shows there with Restore,
 * Retry (never received only) and Discard.
 */
export function NewThreadDraftScreen({ route }: StaticScreenProps<NewThreadDraftParams>) {
  const { machine: machineId, project: projectId = null } = route.params;
  const navigation = useNavigation();
  const data = useAppData();
  const visible = useRouteVisible();
  const server = useServer(machineId);
  const inbox = useInbox(machineId, { enabled: visible });
  const info = useServerInfo(machineId, { enabled: visible }).info;
  const machineSettings = useMachineSettings(machineId);
  const session = useDraftSession(machineId, newThreadProfile(machineSettings), {
    enabled: visible,
  });
  const label = server?.label ?? machineId;
  const [flow] = useState(() => new NewThreadFlow(data, machineId, newThreadKey(projectId), label));
  useEffect(() => {
    flow.setLabel(label);
  }, [flow, label]);
  const state = useSyncExternalStore(flow.subscribe, flow.get);
  const online = server?.online ?? false;
  useEffect(() => {
    if (online && !state.checked) void flow.reconcile();
  }, [flow, online, state.checked]);
  const project =
    projectId === null ? null : (inbox.projects.find((entry) => entry.id === projectId) ?? null);
  const [worktreeChoice, setWorktreeChoice] = useState<boolean | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const now = useNow();
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const git = project?.is_git ?? false;
  const worktree = git && (worktreeChoice ?? defaultWorktree(project, machineSettings));
  const branches = useRead<ProjectBranches>(
    machineId,
    worktree && projectId ? { command: "projects.branches", project_id: projectId } : null,
    (result) => resultOf(result, "projects.branches")?.result ?? null,
  );
  const availability = server ? machineAvailability(server, info?.agents, now) : null;
  const unavailable = !availability?.selectable
    ? server
      ? `${server.label}: ${availability && !availability.selectable ? availability.reason : "unavailable"}. Your draft is kept.`
      : "This machine isn't paired with this phone."
    : null;
  const created = state.threadId !== null;
  // A selected project is never replaced by a projectless chat: until it is
  // known (or after it's gone) nothing is created.
  const projectMissing = projectId !== null && project === null && !created;
  const projectProblem = projectMissing
    ? inbox.source === "live"
      ? `This project isn't on ${label} anymore. Your draft is kept; pick a project again.`
      : `Waiting for ${label}'s projects…`
    : null;
  // The composer itself requires something typed and the machine online.
  const sendBlocked =
    !!unavailable ||
    projectMissing ||
    !state.checked ||
    state.heldCreate !== null ||
    state.pendingSend !== null;

  const openThread = (threadId: string) =>
    navigation
      .getParent()
      ?.dispatch(StackActions.replace("Thread", { machine: machineId, thread: threadId }));
  const opened = (threadId: string | null) => {
    if (threadId !== null && alive.current) openThread(threadId);
    return threadId !== null;
  };

  /** The first send: true once the thread exists and the prompt was sent. */
  const submitFirst = async (message: FirstMessage): Promise<boolean> =>
    opened(
      await flow.submit(
        message,
        () => {
          if (projectId !== null && project === null) {
            throw new Error("The selected project isn't available.");
          }
          return threadsCreateCommand({
            project,
            worktree,
            base,
            settings: session.settings,
            title,
          });
        },
        () => alive.current,
      ),
    );

  const branchList = branches.state === "ready" ? branches.value.branches : [];
  const baseLabel =
    base === null
      ? "Checkout HEAD"
      : (branchList.find((entry) => entry.reference === base)?.name ?? base);
  const held = state.heldCreate ? heldCreateNotice(state.heldCreate, label) : null;

  return (
    <View style={styles.page}>
      <Screen testID="newThread.draft">
        <ListSection>
          <ListRow
            leading={<ProjectIcon machineId={machineId} project={project} fallbackId={projectId} />}
            label={project?.name ?? (projectId === null ? "Projectless chat" : projectId)}
            description={`On ${label}${created ? " · thread created" : ""}`}
            accessory={
              state.threadId !== null ? (
                <Button
                  label="Open thread"
                  tone="neutral"
                  onPress={() => openThread(state.threadId!)}
                  testID="newThread.draft.open"
                />
              ) : undefined
            }
          />
        </ListSection>
        {unavailable ? (
          <Notice tone="warn" title={unavailable} testID="newThread.draft.unavailable" />
        ) : null}
        {projectProblem ? (
          <Notice tone="warn" title={projectProblem} testID="newThread.draft.projectMissing" />
        ) : null}
        {held && state.heldCreate ? (
          <Notice
            tone="warn"
            title={held.title}
            detail={held.detail}
            testID="newThread.draft.held"
          />
        ) : null}
        {held && state.heldCreate ? (
          <View style={styles.actions}>
            <Button
              label={held.action}
              tone="neutral"
              busy={state.busy}
              disabled={state.busy || !online}
              onPress={() =>
                void (state.heldCreate?.kind === "unknown"
                  ? flow.reconcile()
                  : flow.releaseCreate())
              }
              testID="newThread.draft.heldAction"
            />
          </View>
        ) : null}
        {state.problem ? (
          <Notice tone="bad" title={state.problem} testID="newThread.draft.problem" />
        ) : null}
        {state.pendingSend !== null || (!state.checked && !state.busy && online) ? (
          <View style={styles.actions}>
            {state.pendingSend !== null ? (
              <Button
                label="Check now"
                tone="neutral"
                busy={state.busy}
                disabled={state.busy || !online}
                onPress={() => void flow.checkSend().then(opened)}
                testID="newThread.draft.check"
              />
            ) : null}
            {!state.checked && !state.busy && online ? (
              <Button
                label="Check again"
                tone="neutral"
                onPress={() => void flow.reconcile()}
                testID="newThread.draft.recheck"
              />
            ) : null}
          </View>
        ) : null}
        {git ? (
          <ListSection title="Workspace">
            <ToggleRow
              label="Work in a new worktree"
              description="Keeps the checkout untouched."
              value={worktree}
              onChange={setWorktreeChoice}
              disabled={created}
              testID="newThread.draft.worktree"
            />
            {worktree ? (
              <ContextMenu
                trigger="press"
                title="Start the worktree from"
                items={[
                  { id: CHECKOUT_HEAD, title: "Checkout HEAD", checked: base === null },
                  ...branchList.map((entry) => ({
                    id: entry.reference,
                    title: entry.name,
                    subtitle: entry.remote ? "Remote" : "Local",
                    checked: base === entry.reference,
                  })),
                ]}
                onSelect={(id) => setBase(id === CHECKOUT_HEAD ? null : id)}
                testID="newThread.draft.base"
              >
                <ListRow
                  label="Base"
                  detail={branches.state === "loading" ? "Loading…" : baseLabel}
                  detailMono
                  description={
                    branches.state === "failed"
                      ? describeFailure("List branches", label, branches.error)
                      : undefined
                  }
                  disabled={created}
                />
              </ContextMenu>
            ) : null}
          </ListSection>
        ) : null}
        <FormField
          label="Title (optional)"
          value={title}
          onChangeText={setTitle}
          placeholder="Named from the first message"
          editable={!created}
          testID="newThread.draft.title"
        />
        {projectId === null ? (
          <AppText variant="caption" tone="muted">
            A projectless chat runs in a temporary workspace with no worktree or branch.
          </AppText>
        ) : null}
      </Screen>
      <DraftComposer
        machineId={machineId}
        draftKey={state.draftKey}
        sessionControls={
          <DraftSessionControls
            machineId={machineId}
            session={session}
            locked={created || state.busy}
            enabled={visible}
          />
        }
        busy={state.busy}
        sendBlocked={sendBlocked}
        onSubmit={submitFirst}
        onRetry={(commandId) => void flow.retrySend(commandId).then(opened)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.sm },
});
