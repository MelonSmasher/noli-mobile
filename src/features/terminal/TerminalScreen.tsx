import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Alert, Linking, StyleSheet, View } from "react-native";
import Animated, { useAnimatedKeyboard, useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { TerminalHost } from "@melonsmasher/noli-presentation/terminal";

import { createTerminalHost } from "../../../modules/noli-runtime/src/terminal";
import { NoliTerminalNative, NoliTerminalView } from "../../../modules/noli-terminal/src/native";
import { useAppData, useServer, type AppData } from "../../data";
import { MONO_FONT_FAMILY } from "../../fonts";
import type { ThreadParams } from "../../screens/ThreadScreen";
import { NotPairedState } from "../../screens/NotPairedState";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { ContextMenu } from "../../ui/ContextMenu";
import { playHaptic } from "../../ui/haptics";
import { IconButton } from "../../ui/IconButton";
import { SPACE } from "../../ui/metrics";
import { Notice } from "../../ui/Notice";
import { Screen } from "../../ui/Screen";
import { useTheme } from "../../ui/theme";
import { useComposerInsert } from "../composer";
import { terminalReference } from "./attach";
import type { TerminalController, TerminalStatus, TerminalViewState } from "./controller";
import type { KeyBarAction } from "./keys";
import { terminalMenu, type TerminalMenuId } from "./menu";
import { NativeSurface } from "./native-surface";
import { stepFontSize, usePreferences } from "./preferences";
import { terminalPreferences } from "./preferences-native";
import { terminalStore, type ThreadTerminals } from "./store";
import { TerminalKeyBar } from "./TerminalKeyBar";

/** One host per data layer: it learns each terminal's server from its stream's checkpoints. */
const hosts = new WeakMap<AppData, TerminalHost>();

function hostFor(data: AppData): TerminalHost {
  let host = hosts.get(data);
  if (!host) {
    host = createTerminalHost(data);
    hosts.set(data, host);
  }
  return host;
}

/** OSC 8 links open only on these schemes, after the user confirms the target. */
const LINK_SCHEMES: Readonly<Record<string, true>> = { "https:": true, "http:": true };

const ABOUT =
  "This is a shell on the thread's machine, in its workspace. It keeps running while you switch to the conversation or changes. " +
  "When the app is in the background its connection drops; the machine keeps a terminal nobody is attached to for 2 minutes, then closes it. " +
  "For long interactive work, run tmux or screen in it. Closing a tab ends its shell; it does not say whether programs it started stopped.";

/** Terminal: tabs of server PTYs on the thread's machine, a native renderer and a key bar. */
export function TerminalScreen({ route }: StaticScreenProps<ThreadParams>) {
  const { machine, thread } = route.params;
  const server = useServer(machine);
  if (!server) {
    return (
      <Screen centred testID="terminal.screen">
        <NotPairedState machine={machine} subject="a terminal" testID="terminal.unavailable" />
      </Screen>
    );
  }
  return (
    <Terminals machineId={machine} threadId={thread} label={server.label} online={server.online} />
  );
}

function Terminals({
  machineId,
  threadId,
  label,
  online,
}: {
  readonly machineId: string;
  readonly threadId: string;
  readonly label: string;
  readonly online: boolean;
}) {
  const navigation = useNavigation();
  const data = useAppData();
  const { terminal: palette } = useTheme();
  const preferences = usePreferences(terminalPreferences);
  const terminals = useSyncExternalStore(terminalStore.subscribe, () =>
    terminalStore.thread(machineId, threadId),
  );
  const active = terminals?.tabs.find((tab) => tab.id === terminals.active)?.controller ?? null;
  // The composer's insert (as Changes and desktop use): it waits for the thread's
  // current binding and its saved draft to load, so attaching never replaces a draft.
  const insert = useComposerInsert(machineId, threadId, null);
  const [attaching, setAttaching] = useState(false);

  const attach = useCallback(
    (controller: TerminalController, text: string) => {
      const terminalId = controller.state.terminalId;
      if (!terminalId) return;
      setAttaching(true);
      const reference = terminalReference({
        text,
        terminalId,
        machineId,
        machineLabel: label,
        threadId,
        now: Date.now(),
      });
      void insert(reference)
        .then(
          () => {
            playHaptic("copy");
            navigation.navigate("Thread", {
              machine: machineId,
              thread: threadId,
              focus: "composer",
            });
          },
          (error: unknown) =>
            Alert.alert("Not attached", error instanceof Error ? error.message : String(error)),
        )
        .finally(() => setAttaching(false));
    },
    [insert, label, machineId, navigation, threadId],
  );

  const open = useCallback(() => {
    terminalStore.open(machineId, threadId, {
      host: hostFor(data),
      // The renderer's first size; the PTY opens at the view's measured grid.
      cols: 80,
      rows: 24,
      mode: preferences.prediction,
      shellIntegration: preferences.shellIntegration,
      surface: (cols, rows) => new NativeSurface(cols, rows),
    });
  }, [data, machineId, threadId, preferences.prediction, preferences.shellIntegration]);

  // The first visit opens a shell; returning shows the thread's live tabs.
  useEffect(() => {
    if (online && !terminalStore.thread(machineId, threadId)) open();
  }, [online, machineId, threadId, open]);

  useEffect(() => {
    for (const tab of terminals?.tabs ?? []) tab.controller.surface.setTheme(palette);
  }, [terminals, palette]);

  useEffect(() => terminalStore.setMode(preferences.prediction), [preferences.prediction]);

  const statuses = useTabStatuses(terminals);

  const onMenu = useCallback(
    (id: TerminalMenuId) => {
      if (id.startsWith("session:")) {
        terminalStore.select(machineId, threadId, Number(id.slice("session:".length)));
        return;
      }
      switch (id) {
        case "new":
          open();
          return;
        case "close":
          if (terminals?.active != null) terminalStore.close(machineId, threadId, terminals.active);
          return;
        case "restart":
          void active?.restart();
          return;
        case "larger":
        case "smaller":
          terminalPreferences.set({
            fontSize: stepFontSize(preferences.fontSize, id === "larger" ? 1 : -1),
          });
          return;
        case "adaptive":
        case "always":
        case "never":
          terminalPreferences.set({ prediction: id });
          return;
        case "integration":
          terminalPreferences.set({ shellIntegration: !preferences.shellIntegration });
          return;
        case "about":
          Alert.alert("Terminal", ABOUT);
      }
    },
    [open, terminals, active, machineId, threadId, preferences],
  );

  useLayoutEffect(() => {
    const items = terminalMenu({
      machineLabel: label,
      online,
      tabs: (terminals?.tabs ?? []).map((tab, index) => ({
        id: tab.id,
        status: statuses[index] ?? "starting",
      })),
      active: active ? (terminals?.active ?? null) : null,
      preferences,
    });
    navigation.setOptions({
      headerRight: () => (
        <ContextMenu items={items} onSelect={onMenu} trigger="press" testID="terminal.menu">
          {/* The only way to switch shells: TalkBack activates through onPress, which opens it. */}
          {(open) => (
            <IconButton
              icon="more"
              accessibilityLabel="Terminal options"
              onPress={open}
              testID="terminal.options"
            />
          )}
        </ContextMenu>
      ),
    });
  }, [navigation, onMenu, online, active, terminals, statuses, label, preferences]);

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]} testID="terminal.screen">
      {!online ? (
        <View style={styles.notice}>
          <Notice
            tone="warn"
            title={`${label} is offline`}
            detail="The terminal reconnects when the machine does."
          />
        </View>
      ) : null}
      {active ? (
        <Pane
          key={terminals!.active}
          controller={active}
          machineLabel={label}
          fontSize={preferences.fontSize}
          attaching={attaching}
          onAttach={(text) => attach(active, text)}
        />
      ) : online ? null : (
        <View style={styles.empty}>
          <AppText tone="muted">No terminal is open.</AppText>
        </View>
      )}
    </View>
  );
}

/**
 * Each tab's status, for the menu's session rows: one snapshot string across
 * every tab's controller, so a status change re-renders and nothing else does.
 */
function useTabStatuses(terminals: ThreadTerminals | null): readonly TerminalStatus[] {
  const tabs = terminals?.tabs;
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = (tabs ?? []).map((tab) => tab.controller.subscribe(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [tabs],
  );
  const snapshot = useSyncExternalStore(subscribe, () =>
    (tabs ?? []).map((tab) => tab.controller.state.status).join(","),
  );
  return useMemo(() => (snapshot ? (snapshot.split(",") as TerminalStatus[]) : []), [snapshot]);
}

function useControllerState(controller: TerminalController): TerminalViewState {
  return useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.state,
  );
}

function Pane({
  controller,
  machineLabel,
  fontSize,
  attaching,
  onAttach,
}: {
  readonly controller: TerminalController;
  readonly machineLabel: string;
  readonly fontSize: number;
  readonly attaching: boolean;
  readonly onAttach: (text: string) => void;
}) {
  const state = useControllerState(controller);
  const insets = useSafeAreaInsets();
  const keyboard = useAnimatedKeyboard();
  const [focused, setFocused] = useState(true);
  const [selection, setSelection] = useState(false);
  const surface = controller.surface as NativeSurface;
  const operable = state.status === "live" || state.status === "reconnecting";

  // The key bar rides on the keyboard, or on the safe area when it is hidden.
  const keyBarStyle = useAnimatedStyle(() => ({
    paddingBottom: Math.max(keyboard.height.value, insets.bottom),
  }));

  const onKey = useCallback(
    (action: KeyBarAction) => {
      switch (action.kind) {
        case "key":
          controller.key(action.key);
          return;
        case "text":
          controller.type(action.text);
          return;
        case "modifier":
          controller.toggleModifier(action.modifier);
          return;
        case "interrupt":
          void controller.interrupt();
          return;
        case "paste":
          void NoliTerminalNative.pasteText().then((text) => {
            if (text) controller.paste(text);
          });
      }
    },
    [controller],
  );

  const onLink = useCallback((uri: string) => {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      return;
    }
    if (!LINK_SCHEMES[url.protocol]) {
      Alert.alert(
        "Link not opened",
        `The terminal printed a ${url.protocol} link, which this app does not open.`,
      );
      return;
    }
    Alert.alert("Open link?", url.href, [
      { text: "Cancel", style: "cancel" },
      { text: "Open", onPress: () => void Linking.openURL(url.href) },
    ]);
  }, []);

  const notice = useMemo(() => noticeFor(state, machineLabel), [state, machineLabel]);

  return (
    <View style={styles.pane}>
      {notice ? (
        <View style={styles.notice}>
          <Notice
            tone={notice.tone}
            title={notice.title}
            detail={notice.detail}
            testID="terminal.notice"
          />
          {notice.restart ? (
            <View style={styles.restart}>
              <Button
                label="Restart"
                onPress={() => void controller.restart()}
                testID="terminal.restart"
              />
            </View>
          ) : null}
        </View>
      ) : null}
      <NoliTerminalView
        style={styles.terminal}
        handle={surface.handle}
        fontFamily={MONO_FONT_FAMILY}
        fontSize={fontSize}
        focused={focused && operable}
        onInput={(event) => controller.type(event.nativeEvent.data)}
        onResize={(event) =>
          controller.resize(
            event.nativeEvent.cols,
            event.nativeEvent.rows,
            event.nativeEvent.replies,
          )
        }
        onSelection={(event) => setSelection(event.nativeEvent.active)}
        onLink={(event) => onLink(event.nativeEvent.uri)}
        onPress={() => setFocused(true)}
        testID="terminal.view"
      />
      {selection ? (
        <SelectionBar
          attaching={attaching}
          onCopy={() => {
            const text = surface.selectionText();
            if (text) NoliTerminalNative.copyText(text);
            playHaptic("copy");
          }}
          onAttach={() => {
            const text = surface.selectionText();
            if (text) onAttach(text);
          }}
          onClear={() => {
            surface.clearSelection();
            setSelection(false);
          }}
        />
      ) : null}
      <Animated.View style={keyBarStyle}>
        <TerminalKeyBar modifier={state.modifier} disabled={!operable} onAction={onKey} />
      </Animated.View>
    </View>
  );
}

export function SelectionBar({
  attaching = false,
  onCopy,
  onAttach,
  onClear,
}: {
  /** An attach is waiting for the conversation's draft; a second one would add the output twice. */
  readonly attaching?: boolean;
  readonly onCopy: () => void;
  readonly onAttach: () => void;
  readonly onClear: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.selection,
        { backgroundColor: colors.groupedSection, borderTopColor: colors.separator },
      ]}
    >
      <Button label="Copy" tone="neutral" onPress={onCopy} testID="terminal.selection.copy" />
      <Button
        label="Attach to message"
        disabled={attaching}
        busy={attaching}
        onPress={onAttach}
        testID="terminal.selection.attach"
      />
      <Button label="Clear" tone="neutral" onPress={onClear} testID="terminal.selection.clear" />
    </View>
  );
}

interface TerminalNotice {
  readonly tone: "info" | "warn" | "bad";
  readonly title: string;
  readonly detail?: string;
  readonly restart?: boolean;
}

/** What the terminal says about itself, honestly: never claiming why a terminal went away. */
export function noticeFor(state: TerminalViewState, machineLabel: string): TerminalNotice | null {
  switch (state.status) {
    case "missing":
      return {
        tone: "info",
        title: "Terminal is no longer available",
        detail:
          "Start a new shell to continue. A terminal nobody is attached to closes after 2 minutes.",
        restart: true,
      };
    case "limit":
      return {
        tone: "bad",
        title: `${machineLabel} has 16 terminals open`,
        detail:
          "That is the most it runs at once, counting Noli desktop's. Close one, then restart.",
        restart: true,
      };
    case "failed":
      return { tone: "bad", title: "The terminal stopped", detail: state.error, restart: true };
    case "exited":
      return { tone: "info", title: "The shell exited", restart: true };
    case "reconnecting":
      return { tone: "info", title: "Reconnecting…" };
    default:
      break;
  }
  // A refused input is said first: nothing else on screen tells the user it was not sent.
  if (state.warning) return { tone: "warn", title: state.warning };
  if (state.waitingForGrid) {
    return {
      tone: "info",
      title: "Preparing the terminal…",
      detail: "The shell opens once the screen is laid out.",
    };
  }
  if (state.unmeasured) {
    return {
      tone: "warn",
      title: "The shell started before the screen size was known",
      detail: "It resizes when the terminal view lays out. Press Ctrl+L if the prompt looks wrong.",
    };
  }
  if (state.gap) {
    return {
      tone: "warn",
      title: "Some output was lost",
      detail:
        "The terminal shows the latest output it kept. Press Ctrl+L or redraw the program to refresh the screen.",
    };
  }
  if (state.legacy) {
    return {
      tone: "warn",
      title: `${machineLabel} runs an older Noli`,
      detail:
        "The terminal polls for output and can't predict typing. Update Noli on that machine for streaming.",
    };
  }
  return null;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  pane: { flex: 1 },
  terminal: { flex: 1 },
  notice: { padding: SPACE.xs, gap: SPACE.xs },
  restart: { alignItems: "flex-start" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center" },
  selection: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingVertical: SPACE.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
