import type { ImageAttachment, MessageQueue, QueuedMessage } from "@melonsmasher/noli-contracts";
import {
  contextDisplayText,
  formatContextDelivery,
} from "@melonsmasher/noli-presentation/composer";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  canThread,
  resolveDelivery,
  showsResume,
  showsStop,
  threadRunning,
  type ComposerDelivery,
  type ComposerMode,
  type FollowUpBehavior,
} from "./delivery";
import { EMPTY_DRAFT, type ComposerPort } from "./port";
import { useComposerPreferences, type PreferencesStore } from "./preferences";
import { EMPTY_QUEUE, queueCommand, queueErrorMessage, type QueueAction } from "./queue";
import { prepareThreadReferences } from "./references";
import { submitDraft, type SubmitResult } from "./submit";

/*
 * The composer's state and actions for one conversation (desktop
 * `Composer.svelte` script). The draft lives in the data layer
 * (`port.draft`, persisted ≤ 500 ms after typing); this hook mirrors its text
 * so typing never waits on storage, and keeps a queued message being edited
 * in memory: editing a queued message never overwrites the saved draft, so
 * an app kill mid-edit loses nothing typed.
 */

/** A server-queued message open in the composer. */
export interface QueueEdit {
  readonly id: string;
  /**
   * The queue revision the edit is saved against (`expected_revision`): the
   * one it was opened at; `null` after a save that left newer edits open,
   * when the queue's latest revision is used.
   */
  readonly revision: number | null;
  readonly text: string;
  readonly images: readonly ImageAttachment[];
  /** Bumps on every change; a pending save closes the edit only if it is unchanged. */
  readonly generation: number;
  /** This version's text came from typing in the composer's input (see `textRevision`). */
  readonly typed: boolean;
  /**
   * This opening of the edit: kept across its changes, new each time a
   * message is opened, so work bound to one opening (dictation) never
   * reaches a later opening of the same message.
   */
  readonly opening: number;
}

let nextOpening = 1;

/**
 * Draft versions the composer's input wrote. The draft
 * store makes a new object for every edit and publishes the newest once a
 * frame, so a published draft in this set is the echo of typing; any other
 * (an OMP `editor_text`, a reference inserted from another screen, clear on
 * send, a restore, a reload, an accepted menu item or chip change) replaces
 * what the input shows, even when its text is the same.
 */
const TYPED = new WeakSet<object>();

export interface ComposerMessage {
  readonly id: number;
  readonly tone: "bad" | "info";
  readonly message: string;
}

export const GONE_MESSAGE =
  "This queued message already started or was removed. Your edit is back in the composer.";

function base64Bytes(data: string): Uint8Array {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

export interface UseComposerOptions {
  readonly preferences?: PreferencesStore;
}

export function useComposer(
  port: ComposerPort,
  options: UseComposerOptions = {},
): ComposerController {
  const preferences = useComposerPreferences(options.preferences);
  const portRef = useRef(port);
  const scope = `${port.machineId}\n${port.threadId}\n${port.childId ?? ""}`;
  const scopeRef = useRef(scope);
  useLayoutEffect(() => {
    portRef.current = port;
    scopeRef.current = scope;
  });
  /** A check that the composer still shows the conversation it had when called. */
  const currentFor = useCallback(() => {
    const captured = scopeRef.current;
    return () => scopeRef.current === captured;
  }, []);

  // The draft's in-memory state updates synchronously on setText (useDraft),
  // so the editor shows it directly; saving happens ≤ 500 ms later.
  const text = port.draft?.text ?? "";

  const [edit, setEdit] = useState<QueueEdit | null>(null);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<readonly string[]>([]);
  const [messages, setMessages] = useState<readonly ComposerMessage[]>([]);
  const nextMessage = useRef(1);
  /** A queued message edited here that left the queue: its text is rescued into the draft. */
  const [rescued, setRescued] = useState<QueueEdit | null>(null);

  const say = useCallback((message: string, tone: ComposerMessage["tone"] = "bad") => {
    const id = nextMessage.current++;
    setMessages((list) => [...list, { id, tone, message }]);
  }, []);
  const dismiss = useCallback((id: number) => {
    setMessages((list) => list.filter((entry) => entry.id !== id));
  }, []);

  // Transient state belongs to one conversation; input belongs to its draft.
  const [shownScope, setShownScope] = useState(scope);
  if (shownScope !== scope) {
    setShownScope(scope);
    setEdit(null);
    setRescued(null);
    setMessages([]);
    setPending([]);
    setSending(false);
  }

  const editRef = useRef(edit);
  useLayoutEffect(() => {
    editRef.current = edit;
  });
  const setText = useCallback(
    (value: string, typed = false) => {
      if (edit) {
        // Read back at once by async completions and dictation (`peekText`),
        // ahead of the render that shows it.
        if (editRef.current) editRef.current = { ...editRef.current, text: value };
        setEdit((current) =>
          current
            ? { ...current, text: value, generation: current.generation + 1, typed }
            : current,
        );
        return;
      }
      const current = portRef.current;
      current.setText(value);
      // The version this write made (setText updates the draft synchronously).
      const written = current.peekDraft();
      if (typed && written && written !== EMPTY_DRAFT) TYPED.add(written);
    },
    [edit],
  );
  /** The text as it is now (queued edit or draft), for async completions. */
  const peekText = useCallback(
    () => editRef.current?.text ?? portRef.current.peekDraft()?.text ?? "",
    [],
  );

  // --- Mode -------------------------------------------------------------------
  const queue = port.queued ?? EMPTY_QUEUE;
  const running = port.childId === null && threadRunning(port.thread, port.live);
  const canSteer = canThread("steer", port.thread, port.live, port.online);
  const canInterrupt = canThread("interrupt", port.thread, port.live, port.online);
  const delivery = resolveDelivery(running, preferences.followUpBehavior, false, canSteer);
  const alternate = resolveDelivery(running, preferences.followUpBehavior, true, canSteer);
  const shown = edit ? edit.text : text;

  // The input's replacement revision: it advances for every version of the
  // shown text the input didn't type (a new conversation, opening or closing
  // a queued edit, any outside draft version), and stays for echoes of its
  // own typing, which never overwrite newer native text.
  //
  // An outside version is ordered against typing: if the input has
  // already written a newer version to the store by the time this one renders
  // (typed between its publish and its render), that typing superseded it in
  // the store, so it isn't shown either; the native text, the store's newest
  // version and its coming publication then all agree.
  const source: object | null = edit ?? port.draft;
  const [tracked, setTracked] = useState({ source, scope, editing: edit !== null, revision: 0 });
  let textRevision = tracked.revision;
  if (tracked.source !== source || tracked.scope !== scope || tracked.editing !== (edit !== null)) {
    const sameInput = tracked.scope === scope && tracked.editing === (edit !== null);
    const newest = edit ? null : port.peekDraft();
    const echo =
      sameInput &&
      (edit
        ? edit.typed
        : source !== null &&
          (TYPED.has(source) || (newest !== null && newest !== source && TYPED.has(newest))));
    textRevision = echo ? tracked.revision : tracked.revision + 1;
    setTracked({ source, scope, editing: edit !== null, revision: textRevision });
  }
  const attachmentCount = edit ? edit.images.length : (port.draft?.attachments.length ?? 0);
  const empty = !shown.trim() && attachmentCount === 0;
  const held = queue.held != null;
  const mode = useMemo<ComposerMode>(
    () => ({ running, editing: edit !== null, sending, empty, held, delivery }),
    [delivery, edit, empty, held, running, sending],
  );
  /** Queue controls act on a live, current, connected root conversation. */
  const queueAvailable =
    port.childId === null && port.online && !!port.thread && port.thread.state !== "archived";

  // --- Queue ------------------------------------------------------------------
  const queueAction = useCallback(
    async (action: QueueAction): Promise<boolean> => {
      const current = portRef.current;
      if (!queueAvailable) return false;
      const id = action.kind === "resume" ? "" : action.id;
      setPending((list) => [...list, id]);
      try {
        const outcome = await current.mutate(
          queueCommand(current.threadId, (current.queued ?? EMPTY_QUEUE).revision, action),
        );
        if (outcome.state === "succeeded") return true;
        if (outcome.state === "failed")
          say(queueErrorMessage(outcome.error.code, outcome.error.message));
        else
          say(
            "The machine did not confirm this queue change. Check the queue before trying again.",
          );
        return false;
      } catch (error) {
        say(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        setPending((list) => {
          const index = list.indexOf(id);
          return index < 0 ? list : [...list.slice(0, index), ...list.slice(index + 1)];
        });
      }
    },
    [queueAvailable, say],
  );

  const steerQueued = useCallback(
    (id: string) => {
      if (!running || !canSteer) return Promise.resolve(false);
      return queueAction({ kind: "steer", id, turnId: randomUUID() });
    },
    [canSteer, queueAction, running],
  );

  const startEdit = useCallback(
    (message: QueuedMessage) => {
      if (!queueAvailable || sending) return;
      setEdit({
        id: message.id,
        revision: (portRef.current.queued ?? EMPTY_QUEUE).revision,
        text: message.context_source ?? contextDisplayText(message.text),
        images: message.images ?? [],
        generation: 0,
        typed: false,
        opening: nextOpening++,
      });
    },
    [queueAvailable, sending],
  );

  const cancelEdit = useCallback(() => setEdit(null), []);

  const setEditImages = useCallback((images: readonly ImageAttachment[]) => {
    setEdit((current) =>
      current ? { ...current, images, generation: current.generation + 1, typed: false } : current,
    );
  }, []);

  // A message edited here that left the queue (it started, was removed
  // elsewhere, or a save came back `queued.gone`): the latest edit is kept
  // (desktop `endQueueEdit("gone")`), once — the edit closes as it is rescued.
  const [gone, setGone] = useState<string | null>(null);
  if (edit && (edit.id === gone || !queue.items.some((message) => message.id === edit.id))) {
    setEdit(null);
    setRescued(edit);
  } else if (gone !== null && edit?.id !== gone) {
    setGone(null);
  }

  // The rescued text goes into the draft, appended when the draft already has text.
  useEffect(() => {
    if (!rescued) return;
    const current = portRef.current;
    const existing = current.peekDraft()?.text ?? "";
    current.setText(existing.trim() ? `${existing}\n\n${rescued.text}` : rescued.text);
    void (async () => {
      for (const image of rescued.images) {
        try {
          await current.addAttachment({
            name: image.name,
            mimeType: image.mime_type,
            bytes: base64Bytes(image.data),
          });
        } catch (error) {
          say(error instanceof Error ? error.message : String(error));
        }
      }
    })();
  }, [rescued, say]);

  // Its notice is part of the same rescue.
  const [noticed, setNoticed] = useState<QueueEdit | null>(null);
  if (rescued && noticed !== rescued) {
    setNoticed(rescued);
    setMessages((list) => [...list, { id: -list.length - 1, tone: "bad", message: GONE_MESSAGE }]);
  }

  const saveEdit = useCallback(async () => {
    const editing = edit;
    const current = portRef.current;
    if (!editing || !queueAvailable) return;
    const revision = editing.revision ?? (current.queued ?? EMPTY_QUEUE).revision;
    const isCurrent = currentFor();
    setSending(true);
    try {
      const prepared = await prepareThreadReferences(
        editing.text.trim(),
        current.machineId,
        current.threadId,
        (machineId, command) => current.call(machineId, command),
        isCurrent,
      );
      const delivered = formatContextDelivery(prepared.text);
      const outcome = await current.mutate(
        queueCommand(current.threadId, revision, {
          kind: "edit",
          id: editing.id,
          text: delivered,
          contextSource: delivered === prepared.text ? null : prepared.text,
          images: editing.images,
        }),
      );
      if (!isCurrent()) return;
      if (outcome.state === "succeeded") {
        // Text typed while the save was pending stays open for another save.
        setEdit((now) =>
          !now || now.id !== editing.id
            ? now
            : now.generation === editing.generation
              ? null
              : { ...now, revision: null },
        );
        if (prepared.capturedOnly.length)
          say(
            `Live access unavailable—captured excerpt included: ${prepared.capturedOnly.join(", ")}`,
            "info",
          );
      } else if (outcome.state === "failed" && outcome.error.code === "queued.gone") {
        // Rescues the edit as it is now, not this save's snapshot.
        setGone(editing.id);
      } else if (outcome.state === "failed") {
        say(queueErrorMessage(outcome.error.code, outcome.error.message));
      } else {
        say("The machine did not confirm the edit. Check the queue before saving again.");
      }
    } catch (error) {
      if (isCurrent()) say(error instanceof Error ? error.message : String(error));
    } finally {
      if (isCurrent()) setSending(false);
    }
  }, [currentFor, edit, queueAvailable, say]);

  // --- Send -------------------------------------------------------------------
  const send = useCallback(
    async (flipped = false): Promise<SubmitResult | null> => {
      const current = portRef.current;
      if (sending) return null;
      if (edit) {
        await saveEdit();
        return null;
      }
      if (showsResume(mode)) {
        await queueAction({ kind: "resume" });
        return null;
      }
      const draft = current.peekDraft() ?? current.draft;
      if (!draft) return null;
      const chosen: ComposerDelivery = flipped ? alternate : delivery;
      const isCurrent = currentFor();
      setSending(true);
      let result: SubmitResult;
      try {
        result = await submitDraft(current, {
          source: draft.text,
          attachments: draft.attachments,
          delivery: chosen,
          current: isCurrent,
          unchanged: () => {
            const now = current.peekDraft();
            return (
              !!now &&
              now.text === draft.text &&
              now.attachments.length === draft.attachments.length &&
              now.attachments.every((id, index) => id === draft.attachments[index])
            );
          },
        });
      } finally {
        if (isCurrent()) setSending(false);
      }
      if (!isCurrent()) return result;
      // A refused send comes back as a recovery (RecoveryDock shows its reason).
      if (result.kind === "refused" || result.kind === "unresolved") say(result.message);
      // A local command has no recovery to explain its failure.
      else if (result.kind === "failed" && result.local) say(`${result.message} (${result.code})`);
      else if (result.kind === "sent" && result.notice) say(result.notice, "info");
      return result;
    },
    [alternate, currentFor, delivery, edit, mode, queueAction, saveEdit, say, sending],
  );

  const interrupt = useCallback(async () => {
    const current = portRef.current;
    if (!canInterrupt) return;
    const outcome = await current.mutate({
      command: "turns.interrupt",
      thread_id: current.threadId,
    });
    if (outcome.state === "failed") say(outcome.error.message);
    else if (outcome.state === "unresolved")
      say("The machine did not confirm Stop. Check the conversation before trying again.");
  }, [canInterrupt, say]);

  return {
    text: shown,
    textRevision,
    setText,
    peekText,
    draftReady: port.draft !== null,
    edit,
    startEdit,
    cancelEdit,
    setEditImages,
    mode,
    delivery,
    alternate,
    canSteer,
    canInterrupt,
    showStop: showsStop(mode),
    showResume: showsResume(mode),
    queue,
    queueAvailable,
    pending,
    queueAction,
    steerQueued,
    send,
    interrupt,
    messages,
    say,
    dismiss,
    followUpBehavior: preferences.followUpBehavior,
  };
}

export interface ComposerController {
  /** What the input shows: the draft, or the queued message being edited. */
  readonly text: string;
  /**
   * Advances whenever `text` is replaced from outside the input; the input
   * applies `text` only then (see `TYPED`).
   */
  readonly textRevision: number;
  /** `typed` marks a change the input made itself (its echo won't replace newer typing). */
  setText(value: string, typed?: boolean): void;
  /** The saved draft has loaded; input is disabled until then. */
  readonly draftReady: boolean;
  readonly edit: QueueEdit | null;
  startEdit(message: QueuedMessage): void;
  cancelEdit(): void;
  setEditImages(images: readonly ImageAttachment[]): void;
  /** The text as it is now, ahead of rendering: async completions compare against it. */
  peekText(): string;
  readonly mode: ComposerMode;
  readonly delivery: ComposerDelivery;
  /** What the adjacent control (⌘/Ctrl+Enter) does instead. */
  readonly alternate: ComposerDelivery;
  readonly canSteer: boolean;
  readonly canInterrupt: boolean;
  readonly showStop: boolean;
  readonly showResume: boolean;
  readonly queue: MessageQueue;
  readonly queueAvailable: boolean;
  /** Queue ids with a mutation in flight ("" for resume). */
  readonly pending: readonly string[];
  queueAction(action: QueueAction): Promise<boolean>;
  steerQueued(id: string): Promise<boolean>;
  send(flipped?: boolean): Promise<SubmitResult | null>;
  interrupt(): Promise<void>;
  readonly messages: readonly ComposerMessage[];
  say(message: string, tone?: ComposerMessage["tone"]): void;
  dismiss(id: number): void;
  readonly followUpBehavior: FollowUpBehavior;
}
