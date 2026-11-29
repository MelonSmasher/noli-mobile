import type { SubagentInfo, UiCommand } from "@melonsmasher/noli-contracts";
import {
  agentStatus,
  agentTitle,
  statusLabel,
  SUBAGENT_STATUS,
} from "@melonsmasher/noli-presentation/timeline";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";

import { StatusGlyph } from "../../brand";
import { useAppData, useServer } from "../../data";
import { useGlassHeaderOverlap } from "../../navigation/options";
import { NotPairedState } from "../../screens/NotPairedState";
import type { ChildThreadParams } from "../../screens/ThreadScreen";
import { AppText } from "../../ui/AppText";
import { EmptyState } from "../../ui/EmptyState";
import { GlassCapsule, LIQUID_GLASS } from "../../ui/GlassCapsule";
import { IconButton } from "../../ui/IconButton";
import { SPACE } from "../../ui/metrics";
import { MonoMeta } from "../../ui/MonoMeta";
import { Notice } from "../../ui/Notice";
import { StaleLabel } from "../../ui/StaleLabel";
import { makeStyles } from "../../ui/theme";
import { Touchable } from "../../ui/Touchable";
import { ComposerSurface, useComposerPort } from "../composer";
import { ConversationFeed } from "../conversation/ConversationFeed";
import { useKeyboardDrag } from "../conversation/feed/keyboard-drag";
import type { ConversationEnvironment } from "../conversation/conversation-context";
import type { ConversationInput } from "../conversation/feed/projector";
import {
  canStop,
  childPlace,
  childTarget,
  controlReason,
  readOnlyReason,
  type ChildPlace,
} from "./model";
import { useChildConversation } from "./useChildConversation";
import { useRoster } from "./useRoster";

/** A horizontal drag this far, mostly sideways, moves to the next or previous sibling. */
const SWIPE_PX = 64;

/** The parent, or the previous or next sibling: the header button, swipe and pager. */
export type ChildMove = "parent" | "previous" | "next";

/**
 * A sub-agent's conversation, pushed from the roster or an inline card: the
 * root's timeline renderer over the child's transcript, its own composer
 * (Steer by default, Follow-up selectable, Run turn while it rests), Stop
 * with confirmation, and Root › parent › child above it. A parent button,
 * a sideways swipe or the sibling pager move through the lineage.
 */
export function ChildThreadScreen({ route }: StaticScreenProps<ChildThreadParams>) {
  const { machine } = route.params;
  const server = useServer(machine);
  if (!server)
    return (
      <View style={{ flex: 1 }} testID="child.screen">
        <NotPairedState
          machine={machine}
          subject="this sub-agent's thread"
          testID="child.unavailable"
        />
      </View>
    );
  return <ChildThread params={route.params} online={server.online} />;
}

function ChildThread({
  params,
  online,
}: {
  readonly params: ChildThreadParams;
  readonly online: boolean;
}) {
  const styles = useStyles();
  // Under the see-through (Liquid Glass) header the screen starts at the top
  // of the window, so the lineage bar and notices sit below the header and
  // the status bar; the feed's scroll view insets itself. An opaque header
  // (Android, iOS before 26) already lays the screen out below itself.
  const headerOverlap = useGlassHeaderOverlap();
  const navigation = useNavigation();
  const data = useAppData();
  const { machine, thread, child } = params;
  const visible = useIsFocused();
  const roster = useRoster(machine, thread, { visible, poll: false });
  const binding = roster.window.thread?.binding_id ?? null;
  // A deep link carries no binding: the first one seen is the one this screen controls.
  const opened = useOpenedBinding(params.binding, binding);
  const scope = useMemo(
    () => ({
      ...roster.scope,
      superseded: opened !== null && binding !== null && opened !== binding,
    }),
    [roster.scope, opened, binding],
  );
  const agent = roster.all.find((row) => row.id === child) ?? null;
  const conversation = useChildConversation(machine, thread, child, {
    visible,
    online,
    bindingId: binding,
    agent,
    all: roster.all,
  });
  const place = useMemo(() => childPlace(roster.all, child), [roster.all, child]);

  const move = useCallback(
    (to: ChildMove) => {
      if (to === "parent") {
        if (place.parent)
          navigation.dispatch(
            StackActions.replace("ChildThread", {
              machine,
              thread,
              child: place.parent.id,
              binding: opened,
            }),
          );
        else navigation.dispatch(StackActions.popTo("Thread", { machine, thread }));
        return;
      }
      const sibling = to === "next" ? place.next : place.previous;
      if (sibling)
        navigation.dispatch(
          StackActions.replace("ChildThread", { machine, thread, child: sibling, binding: opened }),
        );
    },
    [machine, navigation, opened, place, thread],
  );

  // Stop: confirmed, and checked again against the newest roster when confirmed.
  const latest = useRef({ agent, scope });
  useLayoutEffect(() => {
    latest.current = { agent, scope };
  }, [agent, scope]);
  const [stopping, setStopping] = useState(false);
  const stop = useCallback(() => {
    if (!agent) return;
    const name = agent.agent || agent.id;
    Alert.alert(
      `Stop ${name} for good?`,
      "A stopped child can't be revived. Its recorded conversation stays readable.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Stop",
          style: "destructive",
          onPress: () => {
            const now = latest.current;
            if (!now.agent || !canStop(now.agent, now.scope)) {
              Alert.alert("Not stopped", "This child can no longer be stopped from here.");
              return;
            }
            setStopping(true);
            void data
              .mutate(machine, {
                command: "agents.kill",
                thread_id: thread,
                agent_id: now.agent.id,
              })
              .then((outcome) => {
                if (outcome.state === "failed")
                  Alert.alert(`Couldn't stop ${name}`, outcome.error.message);
                else if (outcome.state === "unresolved")
                  Alert.alert(
                    "Stop not confirmed",
                    `The machine didn't confirm stopping ${name}. Check its status before trying again.`,
                  );
                else if (outcome.result?.command === "agents.kill" && !outcome.result.result.killed)
                  Alert.alert(`Couldn't stop ${name}`, "The bridge didn't confirm it stopped.");
              })
              .catch((error: unknown) =>
                Alert.alert(
                  `Couldn't stop ${name}`,
                  error instanceof Error ? error.message : String(error),
                ),
              )
              .finally(() => setStopping(false));
          },
        },
      ],
    );
  }, [agent, data, machine, thread]);

  const stoppable = agent !== null && canStop(agent, scope);
  // The header opens the feed's find bar.
  const [findOpen, setFindOpen] = useState(false);
  const openFind = useCallback(() => setFindOpen(true), []);
  const closeFind = useCallback(() => setFindOpen(false), []);
  const keyboardDrag = useKeyboardDrag();
  useChildHeader(
    params,
    agent,
    scope.rootLive,
    { stoppable, stopping, stop },
    move,
    place.parent !== null,
    openFind,
  );

  const pan = usePanGesture({
    activeOffsetX: [-24, 24],
    failOffsetY: [-14, 14],
    runOnJS: true,
    onDeactivate: (event) => {
      if (event.canceled || Math.abs(event.translationX) < SWIPE_PX) return;
      move(event.translationX < 0 ? "next" : "previous");
    },
  });

  const base = useComposerPort(machine, thread, child);
  const port = useMemo(
    () => ({
      ...base,
      mutate: (command: UiCommand) =>
        conversation.deliver(command, (sent) => data.mutate(machine, sent)),
    }),
    [base, conversation, data, machine],
  );

  const input = useMemo<ConversationInput>(
    () => ({
      key: `${machine}/${thread}/child/${child}`,
      items: conversation.items,
      runningTools: [],
      drafts: [],
      agents: roster.all,
      ...(conversation.context ? { child: { agentId: child, context: conversation.context } } : {}),
    }),
    [child, conversation.context, conversation.items, machine, roster.all, thread],
  );
  const readOnly = readOnlyReason(scope);
  const environment = useMemo<ConversationEnvironment>(
    () => ({
      machineId: machine,
      threadId: thread,
      live: roster.window.live,
      agents: roster.all,
      readOnly: readOnly !== null,
      openAgent: (id) =>
        navigation.dispatch(
          StackActions.push("ChildThread", { machine, thread, child: id, binding: opened }),
        ),
    }),
    [machine, navigation, opened, readOnly, roster.all, roster.window.live, thread],
  );
  const history = useMemo(
    () => ({
      hasEarlier: conversation.hasEarlier,
      loadingEarlier: conversation.loadingEarlier,
      loadEarlier: conversation.loadEarlier,
    }),
    [conversation.hasEarlier, conversation.loadingEarlier, conversation.loadEarlier],
  );

  if (!agent)
    return (
      <View style={[styles.screen, { paddingTop: headerOverlap }]} testID="child.screen">
        <EmptyState
          title="Child not found"
          detail={
            roster.window.source === "none"
              ? "Loading the thread's roster…"
              : "This child isn't in the thread's recorded roster."
          }
          action={{
            label: "Back to the thread",
            onPress: () => move("parent"),
            testID: "child.back",
          }}
          testID="child.missing"
        />
      </View>
    );

  const blocked = controlReason(agent, scope);
  // Advisors, the root, terminated, unknown and earlier-session children take no input at all.
  const composable = blocked === null || blocked === readOnly;
  const status = agentStatus(agent, scope.rootLive);
  return (
    <View style={styles.screen} testID="child.screen">
      <View style={{ paddingTop: headerOverlap }} testID="child.top">
        <Lineage params={params} opened={opened} place={place} onMove={move} agent={agent} />
        {readOnly ? (
          <Notice tone="info" title="Read-only" detail={readOnly} testID="child.readOnly" />
        ) : null}
        {!readOnly && blocked ? (
          <Notice tone="info" title="No controls" detail={blocked} testID="child.blocked" />
        ) : null}
        {conversation.savedMs !== null ? (
          <View style={styles.saved}>
            <StaleLabel at={conversation.savedMs} testID="child.saved" />
          </View>
        ) : null}
        {conversation.error ? (
          <Notice
            tone="bad"
            title="Couldn't read the child's conversation"
            detail={conversation.error}
          />
        ) : null}
      </View>
      <GestureDetector gesture={pan}>
        <View
          style={styles.feed}
          accessibilityLabel={`${agentTitle(agent)}, ${statusLabel(status)}`}
        >
          <ConversationFeed
            input={input}
            environment={environment}
            history={history}
            findOpen={findOpen}
            onCloseFind={closeFind}
            {...(composable ? { keyboardDrag: keyboardDrag.drag } : {})}
            empty={
              <AppText
                variant="footnote"
                tone="muted"
                style={styles.empty}
                accessibilityLiveRegion="polite"
              >
                {conversation.loading
                  ? "Reading the child's conversation…"
                  : online
                    ? "No output from this child yet."
                    : "Nothing from this child is saved on this phone. Reconnect to read it."}
              </AppText>
            }
          />
        </View>
      </GestureDetector>
      {composable ? (
        <ComposerSurface
          port={port}
          child={childTarget(agent, scope)}
          inputNativeID={keyboardDrag.inputNativeID}
          onHeightChange={keyboardDrag.onComposerHeight}
        />
      ) : null}
    </View>
  );
}

/** The binding this screen first saw, held for its lifetime: a later session is not its own. */
function useOpenedBinding(
  fromRoute: string | null | undefined,
  observed: string | null,
): string | null {
  const [held, setHeld] = useState<string | null>(fromRoute ?? observed);
  if (held === null && observed !== null) setHeld(observed);
  return held;
}

/** Root › parent › child by identity, with the sibling pager. */
function Lineage({
  params,
  opened,
  place,
  agent,
  onMove,
}: {
  readonly params: ChildThreadParams;
  /** The binding this screen holds; every ancestor it opens keeps it (stale navigation stays stale). */
  readonly opened: string | null;
  readonly place: ChildPlace;
  readonly agent: SubagentInfo;
  readonly onMove: (to: ChildMove) => void;
}) {
  const styles = useStyles();
  const navigation = useNavigation();
  return (
    <View style={styles.lineage} testID="child.lineage">
      <View style={styles.crumbs} accessibilityRole="toolbar" accessibilityLabel="Lineage">
        <Touchable
          accessibilityRole="link"
          accessibilityLabel="Root conversation"
          onPress={() =>
            navigation.dispatch(
              StackActions.popTo("Thread", { machine: params.machine, thread: params.thread }),
            )
          }
          testID="child.crumb.root"
        >
          <AppText variant="caption" tone="accent" weight="semibold">
            Root
          </AppText>
        </Touchable>
        {place.path.map((step) => (
          <View key={step.id} style={styles.crumb}>
            <AppText variant="caption" tone="muted" aria-hidden>
              ›
            </AppText>
            {step.id === agent.id ? (
              <AppText
                variant="caption"
                weight="semibold"
                numberOfLines={1}
                accessibilityRole="text"
              >
                {step.agent || step.id}
              </AppText>
            ) : (
              <Touchable
                accessibilityRole="link"
                accessibilityLabel={`Open ${step.agent || step.id}`}
                onPress={() =>
                  navigation.dispatch(
                    StackActions.replace("ChildThread", {
                      machine: params.machine,
                      thread: params.thread,
                      child: step.id,
                      binding: opened,
                    }),
                  )
                }
                testID={`child.crumb.${step.id}`}
              >
                <AppText variant="caption" tone="accent" numberOfLines={1}>
                  {step.agent || step.id}
                </AppText>
              </Touchable>
            )}
          </View>
        ))}
      </View>
      {place.siblings > 1 ? (
        <View style={styles.pager}>
          <IconButton
            icon="chevronLeft"
            accessibilityLabel="Previous sibling"
            onPress={() => onMove("previous")}
            testID="child.previous"
          />
          <AppText
            variant="caption"
            tone="muted"
            accessibilityLabel={`Sibling ${place.position} of ${place.siblings}`}
          >
            {`${place.position} / ${place.siblings}`}
          </AppText>
          <IconButton
            icon="chevronRight"
            accessibilityLabel="Next sibling"
            onPress={() => onMove("next")}
            testID="child.next"
          />
        </View>
      ) : null}
    </View>
  );
}

/** Title and capsule: parent, Stop while it can be stopped, Find, and the Session sheet for this child. */
function useChildHeader(
  params: ChildThreadParams,
  agent: SubagentInfo | null,
  rootLive: boolean,
  {
    stoppable,
    stopping,
    stop,
  }: { readonly stoppable: boolean; readonly stopping: boolean; readonly stop: () => void },
  move: (to: ChildMove) => void,
  nested: boolean,
  onFind: () => void,
) {
  const navigation = useNavigation();
  const title = agent ? agentTitle(agent) : "Sub-agent";
  const status = agent ? agentStatus(agent, rootLive) : null;
  useLayoutEffect(() => {
    const capsule = (
      <GlassCapsule testID="child.capsule">
        <IconButton
          icon="chevronUp"
          accessibilityLabel={nested ? "Parent agent" : "Root conversation"}
          onPress={() => move("parent")}
          testID="child.parent"
        />
        {stoppable ? (
          <IconButton
            icon="stop"
            accessibilityLabel={stopping ? "Stopping" : "Stop"}
            disabled={stopping}
            onPress={stop}
            testID="child.stop"
          />
        ) : null}
        <IconButton
          icon="search"
          accessibilityLabel="Find in conversation"
          onPress={onFind}
          testID="child.find"
        />
        <IconButton
          icon="more"
          accessibilityLabel="Session"
          onPress={() =>
            navigation.navigate("SessionSheet", {
              machine: params.machine,
              thread: params.thread,
              child: params.child,
            })
          }
          testID="child.session"
        />
      </GlassCapsule>
    );
    navigation.setOptions({
      headerTitle: () => (
        <View
          accessibilityRole="header"
          style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}
        >
          <View style={{ flexShrink: 1 }}>
            <AppText variant="headline" weight="heavy" numberOfLines={1}>
              {title}
            </AppText>
            <MonoMeta parts={[agent?.agent, agent?.model ?? null]} testID="child.subtitle" />
          </View>
          {status ? (
            <StatusGlyph kind={SUBAGENT_STATUS[status]} label={statusLabel(status)} />
          ) : null}
        </View>
      ),
      ...(LIQUID_GLASS
        ? {
            unstable_headerRightItems: () => [
              { type: "custom" as const, element: capsule, hidesSharedBackground: true },
            ],
          }
        : { headerRight: () => capsule }),
    });
  }, [agent, move, navigation, nested, onFind, params, status, stop, stoppable, stopping, title]);
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.screen },
    feed: { flex: 1 },
    empty: { textAlign: "center", padding: SPACE.md },
    saved: { paddingHorizontal: SPACE.md },
    lineage: {
      flexDirection: "row",
      alignItems: "center",
      gap: SPACE.xs,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.xxs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    crumbs: {
      flex: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: SPACE.xxs,
    },
    crumb: { flexDirection: "row", alignItems: "center", gap: SPACE.xxs, maxWidth: 180 },
    pager: { flexDirection: "row", alignItems: "center" },
  }),
);
