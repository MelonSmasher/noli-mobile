import { formatContextDelivery } from "@melonsmasher/noli-presentation/composer";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAppData, useAttachmentRecords, useDraft, useServer, type DraftKey } from "../../data";
import { SPACE } from "../../ui/metrics";
import { makeStyles } from "../../ui/theme";
import { AttachmentStrip, AttachMenu } from "./attachments/AttachmentStrip";
import { useAttachments } from "./attachments/useAttachments";
import { joinSource, splitSource, type Chip as ChipType } from "./chips";
import { ComposerInput } from "./ComposerInput";
import { ChipPreview, ContextChips } from "./ContextChips";
import { ClippedRow, ComposerButton } from "./controls";
import { EMPTY_DRAFT, type ComposerPort } from "./port";
import { MessageDock, RecoveryDock } from "./StatusDocks";
import { useComposer } from "./useComposer";
import { peekLoaded } from "./useComposerPort";
import { jobCancelStore } from "../agents/useJobCancels";
import { DictationButton, DictationStrip } from "../voice/DictationControls";
import { useComposerDictation } from "../voice/useComposerDictation";

/** The first message of a new thread, as `data.send` takes it (Inbox6 `FirstMessage`). */
export interface DraftSubmit {
  /** Wire text: the source with its readable context appendix. */
  readonly text: string;
  /** The canonical source when it differs from `text`; what a failed send restores. */
  readonly contextSource: string | null;
  readonly attachments: readonly number[];
}

export interface DraftComposerProps {
  readonly machineId: string;
  /**
   * The new-thread draft, then (after the create moved it) the created
   * thread's, whose refused or uncertain first send comes back here.
   */
  readonly draftKey: DraftKey;
  /** The new-thread session controls (`DraftSessionControls`), shown in the bar. */
  readonly sessionControls?: ReactNode;
  /** The owner is checking or creating: the editor is read-only and Send shows busy. */
  readonly busy?: boolean;
  /** Sending can't start now (an earlier create or send is unresolved, the machine is unavailable). */
  readonly sendBlocked?: boolean;
  /** Retries a first send the machine never received, under its own command id. */
  readonly onRetry?: (commandId: string) => void;
  /**
   * Creates the thread and sends the draft (`threads.create`, then the data
   * layer's send with this draft key); resolves false to keep the draft.
   */
  readonly onSubmit: (draft: DraftSubmit) => Promise<boolean>;
}

/**
 * The composer of a new thread before it exists (the new-thread draft step):
 * the same editor, chips, attachments and recoveries as a thread, keyed per
 * project; the slash, `@` and `#` menus need a thread and appear once it does.
 */
export function DraftComposer({ machineId, draftKey, ...rest }: DraftComposerProps) {
  const data = useAppData();
  const server = useServer(machineId);
  const draft = useDraft(machineId, draftKey);
  const records = useAttachmentRecords(draft.draft?.attachments ?? []);
  const port: ComposerPort = {
    machineId,
    machineLabel: server?.label ?? machineId,
    online: server?.online ?? false,
    threadId: "",
    childId: null,
    thread: null,
    live: null,
    // No thread yet, so no session and no jobs.
    sessionLive: false,
    jobCancels: jobCancelStore(data, machineId, "", null),
    queued: null,
    items: [],
    serverInfo: null,
    features: server?.features ?? [],
    connectionGeneration: server?.connectionGeneration ?? 0,
    policy: null,
    commandsRevision: 0,
    // Read-only until the saved draft has loaded.
    draft: server && draft.loaded ? (draft.draft ?? EMPTY_DRAFT) : null,
    attachments: new Map(
      [...records].map(([id, record]) => [
        id,
        { id, name: record.name, mimeType: record.mimeType, bytes: record.bytes },
      ]),
    ),
    setText: draft.setText,
    peekDraft: () => (server ? peekLoaded(data.draft(machineId, draftKey)) : null),
    addAttachment: async (file) => {
      const record = await draft.addAttachment(file);
      return { id: record.id, name: record.name, mimeType: record.mimeType, bytes: record.bytes };
    },
    removeAttachment: draft.removeAttachment,
    readAttachment: (id) => data.attachments.read(id),
    restoreRecovery: draft.restoreRecovery,
    discardRecovery: draft.discardRecovery,
    // A new thread has nothing to send to or change until `onSubmit` creates it.
    send: () => Promise.reject(new Error("Create the thread first.")),
    mutate: () => Promise.reject(new Error("Create the thread first.")),
    call: (target, command) => data.call(target, { command, expected: null }),
    reconnect: () => void data.reconnect(machineId),
    ThreadSources: () => null,
  };
  return <DraftComposerSurface port={port} draftScope={JSON.stringify(draftKey)} {...rest} />;
}

export type DraftComposerSurfaceProps = Omit<DraftComposerProps, "machineId" | "draftKey"> & {
  readonly port: ComposerPort;
  /** Which draft this is (its key); a change stops a recording into the previous one. */
  readonly draftScope?: string;
};

/** The new-thread composer over a port (the data-bound `DraftComposer`, or a test port). */
export function DraftComposerSurface({
  port,
  draftScope = "",
  sessionControls,
  onSubmit,
  busy = false,
  sendBlocked = false,
  onRetry,
}: DraftComposerSurfaceProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [preview, setPreview] = useState<ChipType | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const composer = useComposer(port);
  const attachments = useAttachments(port, composer);
  const { prose, chips } = splitSource(composer.text);
  const empty = composer.mode.empty;
  const [cursor, setCursor] = useState<number | null>(null);
  /** The caret as last reported or set, and where dictation last put it (null: the user moved it). */
  const cursorAt = useRef<number | null>(null);
  const following = useRef<number | null>(null);
  const [focused, setFocused] = useState(false);
  const shown = useRef({ scope: "", focused: false });
  const autoSend = useRef<string | null>(null);
  const submit = async () => {
    const draft = port.peekDraft() ?? port.draft;
    // Touch and hardware keys share this check: never send ahead of an attachment being read.
    if (submitting || busy || sendBlocked || empty || !port.online || !draft || attachments.busy) {
      return;
    }
    setSubmitting(true);
    try {
      const source = draft.text.trim();
      const text = formatContextDelivery(source);
      await onSubmit({
        text,
        contextSource: text === source ? null : source,
        attachments: draft.attachments,
      });
    } catch (error) {
      composer.say(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  // Voice input, as in the thread composer.
  const scope = `${port.machineId}\n${draftScope}`;
  useLayoutEffect(() => {
    shown.current = { scope, focused };
  });
  const dictation = useComposerDictation({
    allowed: composer.draftReady && !submitting && !busy,
    scope,
    caret: () => cursor ?? prose.length,
    target: () => {
      const draft = port;
      const started = scope;
      following.current = cursorAt.current;
      return {
        read: () => splitSource(draft.peekDraft()?.text ?? "").prose,
        write: (next, at) => {
          draft.setText(joinSource(next, splitSource(draft.peekDraft()?.text ?? "").chips));
          // The next dictation starts where this one ended, unless the user moved the caret.
          if (shown.current.scope !== started || cursorAt.current !== following.current) return;
          following.current = at;
          cursorAt.current = at;
          setCursor(at);
        },
        send: (expected) => {
          if (shown.current.scope === started) autoSend.current = expected;
        },
        notify: (message, tone) => {
          if (shown.current.scope === started) composer.say(message, tone);
        },
      };
    },
  });
  useEffect(() => {
    const expected = autoSend.current;
    if (expected === null) return;
    if (splitSource(port.peekDraft()?.text ?? "").prose !== expected) {
      autoSend.current = null;
      return;
    }
    if (prose !== expected) return;
    autoSend.current = null;
    void submit();
  });
  return (
    // Docked at the bottom and lifted by the keyboard less its own safe-area padding (as ThreadComposer).
    <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
      <View
        style={[styles.composer, { paddingBottom: Math.max(insets.bottom, SPACE.xs) }]}
        testID="draftComposer"
      >
        <MessageDock messages={composer.messages} onDismiss={composer.dismiss} />
        <RecoveryDock port={port} disabled={submitting || busy || sendBlocked} onRetry={onRetry} />
        <View style={styles.box}>
          <ContextChips
            prose={prose}
            chips={chips}
            disabled={submitting}
            onRemove={(chip) =>
              composer.setText(
                joinSource(
                  prose,
                  chips.filter((other) => other !== chip),
                ),
              )
            }
            onOpenFile={() => undefined}
            onOpenChip={setPreview}
          />
          <AttachmentStrip
            port={port}
            editImages={null}
            onEditImages={() => undefined}
            disabled={submitting}
          />
          <ComposerInput
            value={prose}
            revision={composer.textRevision}
            placeholder="Ask for changes, explore an idea, or attach images…"
            accessibilityLabel="Message"
            editable={composer.draftReady && !submitting && !busy}
            onChangeText={(next) => composer.setText(joinSource(next, chips), true)}
            onCursor={(position) => {
              // A selection reported while the editor has focus is the user's caret.
              if (!focused) return;
              cursorAt.current = position;
              setCursor(position);
            }}
            onFocusChange={setFocused}
            onKeyCommand={(command) => {
              if (command !== "steerQueued") void submit();
            }}
            testID="draftComposer.input"
          />
          <DictationStrip dictation={dictation} />
          <View style={styles.bar}>
            <ClippedRow>{sessionControls}</ClippedRow>
            <AttachMenu
              busy={attachments.busy}
              disabled={submitting || busy || !composer.draftReady}
              onPick={(source) => void attachments.pick(source)}
            />
            <DictationButton dictation={dictation} testID="draftComposer.mic" />
            <ComposerButton
              icon="send"
              tone="accent"
              accessibilityLabel={
                port.online ? "Start thread" : "Send unavailable: machine offline"
              }
              disabled={
                empty || !port.online || submitting || busy || sendBlocked || attachments.busy
              }
              busy={submitting || busy}
              onPress={() => void submit()}
              testID="draftComposer.send"
            />
          </View>
        </View>
        <ChipPreview chip={preview} onClose={() => setPreview(null)} />
      </View>
    </KeyboardStickyView>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    composer: {
      paddingHorizontal: SPACE.xs,
      paddingTop: SPACE.xxs,
      backgroundColor: colors.screen,
    },
    box: {
      borderWidth: 1,
      borderColor: colors.composerBorder,
      borderRadius: 20,
      backgroundColor: colors.composerBackground,
      overflow: "hidden",
    },
    bar: {
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: SPACE.xxs,
      paddingBottom: SPACE.xxs,
    },
  }),
);
