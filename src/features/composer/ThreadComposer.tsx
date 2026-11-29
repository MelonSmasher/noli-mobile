import { NavigationContext, NavigationRouteContext } from "@react-navigation/native";
import {
  composerTrigger,
  type ComposerTrigger,
  type ContextReference,
} from "@melonsmasher/noli-presentation/composer";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { KeyboardStickyView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../ui/AppText";
import { ContextMenu } from "../../ui/ContextMenu";
import { useWindowLayout } from "../../ui/layout";
import { SPACE } from "../../ui/metrics";
import { makeStyles } from "../../ui/theme";
import { AttachmentStrip, AttachMenu } from "./attachments/AttachmentStrip";
import { useAttachments } from "./attachments/useAttachments";
import {
  childDelivery,
  childSendLabel,
  childSendReason,
  sendToChild,
  type ChildTarget,
} from "./child";
import { joinSource, splitSource, insertReference, type Chip } from "./chips";
import { ComposerInput, type ComposerInputHandle } from "./ComposerInput";
import { ChipPreview, ContextChips, ContextPicker } from "./ContextChips";
import { ClippedRow, ComposerButton } from "./controls";
import { childPlaceholder, composerPlaceholder, sendLabel } from "./delivery";
import { docksMaxHeight } from "./dock/dock-height";
import { InputDock, type InputDockHandle } from "./dock/InputDock";
import { takesComposerText, useLiveInput } from "./dock/live-input";
import { ElapsedVisible } from "./dock/elapsed-clock";
import { SettlingBanner } from "./dock/SettlingBanner";
import { TodoDock } from "./dock/TodoDock";
import type { ComposerPort } from "./port";
import { composerPreferences } from "./preferences";
import { QueuePanel } from "./QueuePanel";
import { ReferenceMenu } from "./ReferenceMenu";
import { SessionControls } from "./session/SessionControls";
import { AutoDecisionNotice, MessageDock, OfflineDock, RecoveryDock } from "./StatusDocks";
import { useComposer } from "./useComposer";
import { DictationButton, DictationStrip } from "../voice/DictationControls";
import { useComposerDictation } from "../voice/useComposerDictation";
import { EditorTextEvents, useComposerPort } from "./useComposerPort";

export interface ComposerSurfaceProps {
  readonly port: ComposerPort;
  /** The open child agent (Agents feature), or `null` for the root conversation. */
  readonly child?: ChildTarget | null;
  /** Reported on layout: where a drag down the timeline meets the composer. */
  readonly onHeightChange?: (height: number) => void;
  /** The editor's `nativeID` (the timeline's KeyboardDragArea). */
  readonly inputNativeID?: string;
}

type DeliveryChoice = "steer" | "follow_up";

/** Focuses the input once when the route asks (`focus: "composer"`) and clears the request. */
function RouteFocus({ onFocus }: { readonly onFocus: () => void }) {
  const navigation = useContext(NavigationContext);
  const route = useContext(NavigationRouteContext);
  const params = route?.params as { focus?: unknown } | undefined;
  const requested = params?.focus === "composer";
  useEffect(() => {
    if (!requested) return;
    onFocus();
    navigation?.setParams({ focus: undefined } as never);
  }, [navigation, onFocus, requested]);
  return null;
}

/**
 * The thread's docked Noli composer (desktop `Composer.svelte`), adapted to a
 * phone: docks (errors, recoveries, Auto Inference, settling, queue, tasks,
 * agent question) grow out of the box; the box holds the `/ @ #` menu,
 * context chips, attachments and the editor; the bar has the session pills,
 * attach, the microphone and Stop/Send. It rides the keyboard
 * (react-native-keyboard-controller `KeyboardStickyView`).
 */
export function ComposerSurface({
  port,
  child = null,
  onHeightChange,
  inputNativeID,
}: ComposerSurfaceProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowLayout();
  const keyboardHeight = useKeyboardState((state) => state.height);
  const docksMax = docksMaxHeight(windowHeight, keyboardHeight, insets.top);
  const composer = useComposer(port);
  const attachments = useAttachments(port, composer);
  const isChild = port.childId !== null;
  const { input, count } = useLiveInput(port);
  const dock = useRef<InputDockHandle>(null);
  const editor = useRef<ComposerInputHandle>(null);
  const { prose, chips } = splitSource(composer.text);
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const [focused, setFocused] = useState(false);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [preview, setPreview] = useState<Chip | null>(null);
  const [childChoice, setChildChoice] = useState<DeliveryChoice>("steer");
  const [childBusy, setChildBusy] = useState(false);
  const [answering, setAnswering] = useState(false);
  const seeded = useRef("");
  /** The user placed the caret in this conversation; until then dictation goes at the end. */
  const [caretPlaced, setCaretPlaced] = useState(false);
  /** Read by dictation's writes, which land after renders. */
  /** The caret as the input last reported it (or dictation last set it). */
  const cursorAt = useRef(0);
  /** Where dictation last put the caret; null once the user moved it elsewhere. */
  const following = useRef<number | null>(null);
  const shown = useRef<{ scope: string; focused: boolean; opening: number | null }>({
    scope: "",
    focused: false,
    opening: null,
  });
  /** Auto-send: the prose a stopped dictation left, waiting for the composer to show it. */
  const autoSend = useRef<string | null>(null);

  // Transient controls reset with the conversation; input belongs to its draft.
  const scope = `${port.machineId}\n${port.threadId}\n${port.childId ?? ""}`;
  const [shownScope, setShownScope] = useState(scope);
  if (shownScope !== scope) {
    setShownScope(scope);
    setCursor(0);
    setCaretPlaced(false);
    setDismissed("");
    setFilePath(null);
    setPreview(null);
  }

  // An editor prompt may carry a draft: offer it once, never over typed text.
  useEffect(() => {
    if (input?.prompt.kind !== "editor" || seeded.current === input.request_id) return;
    seeded.current = input.request_id;
    if (input.prompt.prefill && !composer.text) composer.setText(input.prompt.prefill);
  }, [composer, input]);

  const trigger = !isChild && focused ? composerTrigger(prose, cursor) : null;
  const triggerKey = trigger ? `${trigger.kind}:${trigger.start}` : "";
  const menu = trigger && triggerKey !== dismissed ? trigger : null;
  const answeringText = !!input && takesComposerText(input) && !composer.edit;
  const selectEmpty = input?.prompt.kind === "select" && !prose.trim() && !composer.edit;
  const answerMode = !isChild && (answeringText || selectEmpty);

  /** Typing in the input (its echo never replaces newer native text). */
  const setProse = (next: string) => composer.setText(joinSource(next, chips), true);
  /**
   * Replaces the menu's trigger in `base` (the full source the trigger was
   * read from) with `source`. Async callers pass the text they started from
   * and only call while it is still the current text.
   */
  const accept = (source: string, at: ComposerTrigger, base: string) => {
    const split = splitSource(base);
    const next = `${split.prose.slice(0, at.start)}${source} ${split.prose.slice(at.end)}`;
    const position = at.start + source.length + 1;
    composer.setText(joinSource(next, split.chips));
    setCursor(position);
    requestAnimationFrame(() => editor.current?.setCursor(position));
  };
  const insert = (reference: ContextReference) =>
    composer.setText(insertReference(composer.peekText(), reference));

  const submitAnswer = async () => {
    if (!input || !dock.current || answering) return;
    // What was submitted; text typed while the answer is pending is kept.
    const submitted = composer.peekText();
    const value = submitted.trim();
    const typed = !!value || input.prompt.kind !== "select";
    setAnswering(true);
    try {
      const ok = typed
        ? await dock.current.submitText(input.prompt.kind === "editor" ? submitted : value)
        : await dock.current.submitSelected();
      if (ok && typed && composer.peekText() === submitted) composer.setText("");
    } finally {
      setAnswering(false);
    }
  };

  const delivery = child ? childDelivery(child, childChoice) : null;
  const sendChild = async () => {
    if (!child || !delivery || childBusy) return;
    const source = composer.peekText();
    setChildBusy(true);
    try {
      const result = await sendToChild(port, child, delivery, source);
      if (!result.ok) composer.say(result.message);
      else if (composer.peekText() === source) composer.setText("");
    } finally {
      setChildBusy(false);
    }
  };

  // Touch and hardware-key sends and answers share one eligibility check:
  // offline, empty, busy, or an attachment still being read.
  const primary = (flipped = false) => {
    if (sendDisabled || attachments.busy) return;
    if (child) return void sendChild();
    if (answerMode) return void submitAnswer();
    if (composer.showStop && !flipped) return void composer.interrupt();
    void composer.send(flipped);
  };

  const onKeyCommand = (command: "submit" | "submitAlternate" | "steerQueued") => {
    if (command === "steerQueued") {
      const first = composer.queue.items[0];
      if (!isChild && !input && first && composer.mode.running && composer.canSteer)
        void composer.steerQueued(first.id);
      return;
    }
    if (composer.showStop) return;
    primary(command === "submitAlternate" && !answerMode && !child);
  };

  const placeholder = child
    ? childPlaceholder(child.name, child.parked, childChoice)
    : composerPlaceholder(composer.mode, input?.prompt ?? null);
  const label =
    child && delivery
      ? childSendLabel(child, delivery, childBusy)
      : answerMode
        ? "Submit"
        : sendLabel(composer.mode);
  const offlineReason = port.online ? null : `${port.machineLabel} is offline`;
  const busy = composer.mode.sending || attachments.busy || childBusy || answering;
  const sendDisabled =
    child && delivery
      ? !!childSendReason(child, delivery, composer.text) || childBusy || !port.online
      : answerMode
        ? answering ||
          (!composer.text.trim() &&
            !(
              input?.prompt.kind === "select" ||
              input?.prompt.kind === "editor" ||
              input?.prompt.kind === "text"
            ))
        : !!offlineReason ||
          busy ||
          (!composer.draftReady && !composer.edit) ||
          (!composer.showResume && composer.mode.empty);
  const sendIcon = busy
    ? undefined
    : composer.edit
      ? "check"
      : composer.showResume
        ? "play"
        : !child && composer.mode.running
          ? composer.delivery === "steer"
            ? "steer"
            : "queue"
          : "send";

  const showAlternate =
    !child &&
    !answerMode &&
    !composer.edit &&
    composer.mode.running &&
    !composer.mode.empty &&
    composer.alternate !== composer.delivery;
  const editable =
    composer.edit !== null || composer.draftReady || (!!child && composer.draftReady);

  // --- Voice input -------------------------------------------------------------
  // Dictation belongs to what the input shows when it starts: this
  // conversation's draft, or a queued message open for editing (as desktop,
  // whose composer dictates into either). Opening or closing an edit, like
  // changing conversation, stops the recording.
  // The edit's opening, not its queue id: closing it ends dictation's claim
  // for good, even if the same message is opened again.
  const opening = composer.edit?.opening ?? null;
  const dictationScope = `${scope}\n${opening ?? ""}`;
  useLayoutEffect(() => {
    shown.current = { scope: dictationScope, focused, opening };
  });
  const dictation = useComposerDictation({
    allowed: !child && (composer.edit !== null || composer.draftReady),
    scope: dictationScope,
    caret: () => (caretPlaced ? cursor : prose.length),
    target: () => {
      const started = dictationScope;
      const here = () => shown.current.scope === started;
      following.current = caretPlaced ? cursor : prose.length;
      // The caret follows the transcript only while it is where dictation
      // left it: once the user puts it elsewhere it stays theirs. (Typing or
      // an IME composition changes the text, which ends dictation's writes.)
      const showCaret = (at: number) => {
        if (!here() || following.current === null) return;
        if (shown.current.focused && cursorAt.current !== following.current) {
          following.current = null;
          return;
        }
        following.current = at;
        cursorAt.current = at;
        setCursor(at);
        setCaretPlaced(true);
        if (!shown.current.focused) return;
        // Rechecked when the frame runs: a selection or typing since, a newer
        // transcript, another conversation or edit, or a lost focus each win.
        requestAnimationFrame(() => {
          if (!here() || !shown.current.focused) return;
          if (following.current !== at || cursorAt.current !== at) return;
          editor.current?.setCursor(at);
        });
      };
      const notify = (message: string, tone: "bad" | "info") => {
        if (here()) composer.say(message, tone);
      };
      if (opening !== null) {
        // The queued message's edit, only while it is still open; desktop
        // never auto-sends an edit, so neither does this.
        const { setText, peekText } = composer;
        const open = () => shown.current.opening === opening;
        return {
          read: () => (open() ? splitSource(peekText()).prose : ""),
          write: (next, at) => {
            if (!open()) return;
            setText(joinSource(next, splitSource(peekText()).chips));
            showCaret(at);
          },
          send: () => undefined,
          notify,
        };
      }
      // This conversation's draft, even after the composer moves to another one.
      const draft = port;
      return {
        read: () => splitSource(draft.peekDraft()?.text ?? "").prose,
        write: (next, at) => {
          draft.setText(joinSource(next, splitSource(draft.peekDraft()?.text ?? "").chips));
          showCaret(at);
        },
        send: (expected) => {
          if (here()) autoSend.current = expected;
        },
        notify,
      };
    },
  });
  // Auto-send once the composer shows the final transcript, with Send's own
  // checks; it never stops a turn or answers a prompt it was not asked to.
  useEffect(() => {
    const expected = autoSend.current;
    if (expected === null) return;
    if (splitSource(port.peekDraft()?.text ?? "").prose !== expected) {
      autoSend.current = null;
      return;
    }
    if (prose !== expected) return;
    autoSend.current = null;
    if (sendDisabled || attachments.busy || composer.showStop || (!!input && !answerMode)) return;
    // Sent as the user's Send would be, after this commit (sending updates the composer).
    queueMicrotask(() => primary(false));
  });

  return (
    <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
      <View
        style={[styles.composer, { paddingBottom: Math.max(insets.bottom, SPACE.xs) }]}
        onLayout={(event: LayoutChangeEvent) => onHeightChange?.(event.nativeEvent.layout.height)}
        testID="composer"
      >
        <RouteFocus onFocus={() => editor.current?.focus()} />
        <ScrollView
          style={[styles.docks, { maxHeight: docksMax }]}
          keyboardShouldPersistTaps="handled"
          bounces={false}
          nestedScrollEnabled
          testID="composer.docks"
        >
          {child?.blocked ? (
            <MessageDock
              messages={[{ id: 0, tone: "info", message: child.blocked }]}
              onDismiss={() => undefined}
            />
          ) : null}
          <MessageDock messages={composer.messages} onDismiss={composer.dismiss} />
          <OfflineDock port={port} />
          <RecoveryDock port={port} disabled={busy} />
          {!isChild ? (
            <>
              <AutoDecisionNotice port={port} />
              <SettlingBanner port={port} />
              <QueuePanel composer={composer} />
              <TodoDock port={port} />
              {input && !composer.edit ? (
                <InputDock
                  ref={dock}
                  port={port}
                  input={input}
                  waiting={Math.max(0, count - 1)}
                  onNotice={(message) => composer.say(message, "info")}
                />
              ) : null}
            </>
          ) : null}
        </ScrollView>

        <View style={[styles.box, (focused || composer.mode.running) && styles.boxFocused]}>
          {menu ? (
            <ReferenceMenu
              port={port}
              trigger={menu}
              onAccept={accept}
              getText={composer.peekText}
            />
          ) : null}
          <ContextChips
            prose={prose}
            chips={chips}
            disabled={busy}
            onRemove={(chip) =>
              composer.setText(
                joinSource(
                  prose,
                  chips.filter((other) => other !== chip),
                ),
              )
            }
            onOpenFile={(path) => setFilePath(path)}
            onOpenChip={setPreview}
          />
          <AttachmentStrip
            port={port}
            editImages={composer.edit ? composer.edit.images : null}
            onEditImages={composer.setEditImages}
            disabled={busy}
          />
          <ComposerInput
            ref={editor}
            value={prose}
            revision={composer.textRevision}
            placeholder={placeholder}
            accessibilityLabel={child ? `Message ${child.name}` : "Message"}
            editable={editable && !child?.blocked}
            returnSubmits={input?.prompt.kind !== "editor"}
            onChangeText={(next) => {
              // Typing makes the caret the user's: dictation stops placing it.
              following.current = null;
              setProse(next);
              if (dismissed) setDismissed("");
            }}
            onCursor={(position) => {
              cursorAt.current = position;
              setCursor(position);
              // A selection reported while the editor has focus is the user's caret.
              if (focused) setCaretPlaced(true);
            }}
            onKeyCommand={onKeyCommand}
            onFocusChange={setFocused}
            nativeID={inputNativeID}
            testID="composer.input"
          />
          {!composer.draftReady && !composer.edit ? (
            <AppText variant="caption" tone="muted" style={styles.status}>
              {port.online
                ? "Loading draft…"
                : "This machine's draft storage is unavailable until it reconnects."}
            </AppText>
          ) : null}
          <DictationStrip dictation={dictation} />
          <View style={styles.bar}>
            <ClippedRow>
              {child ? (
                <AppText variant="caption" tone="muted" numberOfLines={1}>
                  {child.model ?? "Model unavailable"}
                  {child.effort ? ` · ${child.effort}` : ""}
                </AppText>
              ) : (
                <SessionControls port={port} />
              )}
            </ClippedRow>
            <View style={styles.right}>
              {menu ? (
                <ComposerButton
                  icon="close"
                  compact
                  accessibilityLabel="Close suggestions"
                  onPress={() => setDismissed(triggerKey)}
                />
              ) : null}
              {!child ? (
                <AttachMenu
                  busy={attachments.busy}
                  disabled={busy || !composer.draftReady}
                  onPick={(source) => void attachments.pick(source)}
                />
              ) : null}
              {!child ? <DictationButton dictation={dictation} testID="composer.mic" /> : null}
              {child && child.running && !child.parked ? (
                <ComposerButton
                  label={childChoice === "steer" ? "Steer" : "Follow-up"}
                  accessibilityLabel={
                    childChoice === "steer"
                      ? "Delivery: steer (interject into the current turn). Switch to follow-up"
                      : "Delivery: follow-up (queue for after this turn). Switch to steer"
                  }
                  disabled={
                    childChoice === "steer"
                      ? !!(child.blocked ?? child.unavailable.follow_up)
                      : !!(child.blocked ?? child.unavailable.steer)
                  }
                  onPress={() => setChildChoice(childChoice === "steer" ? "follow_up" : "steer")}
                  testID="composer.childDelivery"
                />
              ) : null}
              {showAlternate ? (
                <ComposerButton
                  icon={composer.alternate === "steer" ? "steer" : "queue"}
                  accessibilityLabel={
                    composer.alternate === "steer"
                      ? "Steer the running turn instead"
                      : "Queue for after this turn instead"
                  }
                  disabled={sendDisabled}
                  onPress={() => primary(true)}
                  testID="composer.alternate"
                />
              ) : null}
              {!child && composer.showStop && !answerMode ? (
                <ComposerButton
                  icon="stop"
                  tone="danger"
                  accessibilityLabel="Stop the agent"
                  disabled={!composer.canInterrupt}
                  onPress={() => void composer.interrupt()}
                  testID="composer.stop"
                />
              ) : (
                <ContextMenu
                  trigger="longPress"
                  title="While a turn runs, Send"
                  items={[
                    {
                      id: "steer",
                      title: "Steers the running turn",
                      checked: composer.followUpBehavior === "steer",
                    },
                    {
                      id: "queue",
                      title: "Queues for after the turn",
                      checked: composer.followUpBehavior === "queue",
                    },
                  ]}
                  onSelect={(value) => composerPreferences.set({ followUpBehavior: value })}
                >
                  <ComposerButton
                    icon={answerMode ? undefined : sendIcon}
                    label={answerMode ? "Submit" : undefined}
                    tone="accent"
                    accessibilityLabel={
                      offlineReason && !child ? "Send unavailable: machine offline" : label
                    }
                    accessibilityHint={
                      !child && !answerMode
                        ? "Long-press to choose what Send does while a turn runs"
                        : undefined
                    }
                    disabled={sendDisabled}
                    busy={busy && !composer.edit}
                    onPress={() => primary(false)}
                    testID="composer.send"
                  />
                </ContextMenu>
              )}
            </View>
          </View>
        </View>
        <ContextPicker
          key={filePath ?? ""}
          port={port}
          path={filePath}
          onClose={() => setFilePath(null)}
          onInsert={insert}
        />
        <ChipPreview chip={preview} onClose={() => setPreview(null)} />
      </View>
    </KeyboardStickyView>
  );
}

export interface ThreadComposerProps extends Omit<ComposerSurfaceProps, "port"> {
  readonly machineId: string;
  readonly threadId: string;
  readonly childId: string | null;
  /** False while another screen covers the thread: the composer holds no streams. */
  readonly enabled?: boolean;
}

/** The composer bound to the data layer; ThreadScreen's composer slot. */
export function ThreadComposer({
  machineId,
  threadId,
  childId,
  enabled = true,
  ...rest
}: ThreadComposerProps) {
  const port = useComposerPort(machineId, threadId, childId, { enabled });
  return (
    <>
      {/* Root conversation only, and only while in front (see EditorTextEvents). */}
      {enabled && childId === null ? (
        <EditorTextEvents machineId={machineId} threadId={threadId} />
      ) : null}
      {/* Covered, its elapsed times and deadlines stop waking (one shared clock). */}
      <ElapsedVisible value={enabled}>
        <ComposerSurface port={port} {...rest} />
      </ElapsedVisible>
    </>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    composer: { paddingHorizontal: SPACE.xs, paddingTop: SPACE.xxs },
    // Sized by its docks up to docksMax, then scrolls; never grows to fill.
    docks: { flexGrow: 0 },
    box: {
      borderWidth: 1,
      borderColor: colors.composerBorder,
      borderRadius: 20,
      backgroundColor: colors.composerBackground,
      overflow: "hidden",
    },
    boxFocused: { borderColor: colors.composerBorderFocus },
    bar: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: SPACE.xxs,
      paddingBottom: SPACE.xxs,
    },
    right: { flexDirection: "row", alignItems: "center" },
    status: { paddingHorizontal: SPACE.md },
  }),
);
