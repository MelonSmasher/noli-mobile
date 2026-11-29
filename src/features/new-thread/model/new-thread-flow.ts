import type { ThreadSummary, UiCommand, UiCommandResult } from "@melonsmasher/noli-contracts";

import type { AppData, DraftKey, MutationOutcome } from "../../../data";
import { describeFailure, resultOf, unresolvedSentence } from "./outcome";

/** What the flow uses of AppData (the real one in the app and in tests). */
export type FlowData = Pick<
  AppData,
  "mutate" | "send" | "moveDraft" | "retry" | "dismiss" | "ownedOperations" | "operationStatus"
>;

export type NewThreadDraftKey = Extract<DraftKey, { kind: "new_thread" }>;
export type ThreadDraftKey = Extract<DraftKey, { kind: "thread" }>;

export function newThreadKey(projectId: string | null): NewThreadDraftKey {
  return { kind: "new_thread", projectId };
}

/** The new thread's root conversation, before its agent first started. */
export function createdThreadKey(threadId: string): ThreadDraftKey {
  return { kind: "thread", threadId, bindingId: null, childId: null };
}

/** What the composer submits: wire text, the user's source text when it differs, attachment ids. */
export interface FirstMessage {
  readonly text: string;
  readonly contextSource: string | null;
  readonly attachments: readonly number[];
}

/**
 * A `threads.create` made for this draft whose outcome blocks another one:
 * still unknown, created but its thread id no longer available (`pruned`),
 * or never received / uncertain after a reset.
 */
export interface HeldCreate {
  readonly commandId: string;
  readonly kind: "unknown" | "pruned" | "not_received" | "uncertain";
}

export interface FlowState {
  /** Where this screen's draft lives: the new-thread key, then the created thread's. */
  readonly draftKey: DraftKey;
  /** The thread this draft created; the machine and project are fixed from then on. */
  readonly threadId: string | null;
  /** The journal has been checked for this draft's earlier creates. */
  readonly checked: boolean;
  readonly busy: boolean;
  readonly heldCreate: HeldCreate | null;
  /** The first send whose outcome is not known yet; no other send goes until it is. */
  readonly pendingSend: string | null;
  readonly problem: string | null;
}

/**
 * Lazy creation (desktop `#sendPendingChat`): the first send creates the
 * thread, moves the draft to the thread's key, then sends.
 *
 * Everything that must survive the sheet closing lives in the operation
 * journal, owned by the draft: `reconcile` finds an earlier create of this
 * draft and settles it from the server's receipt before any new create, so
 * a create whose answer was lost is never made twice. After the move the
 * screen follows the thread's draft, where a refused or uncertain send
 * comes back as a recovered send; an unresolved send blocks further sends
 * and is retried only with its own command id.
 */
export class NewThreadFlow {
  #state: FlowState;
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly data: FlowData,
    private readonly machineId: string,
    private readonly key: NewThreadDraftKey,
    /** The machine's display name for messages; the screen keeps it current (`setLabel`). */
    private label: string,
  ) {
    this.#state = {
      draftKey: key,
      threadId: null,
      checked: false,
      busy: false,
      heldCreate: null,
      pendingSend: null,
      problem: null,
    };
  }

  setLabel(label: string): void {
    this.label = label;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  get = (): FlowState => this.#state;

  /**
   * Settles this draft's earlier `threads.create` from the journal and the
   * server's receipt. Until it has run, nothing is created.
   */
  async reconcile(): Promise<void> {
    if (this.#state.busy) return;
    this.#set({ busy: true });
    try {
      await this.#reconcile();
    } catch (error) {
      this.#set({ problem: describeFailure("Check earlier send", this.label, error) });
    } finally {
      this.#set({ busy: false });
    }
  }

  /**
   * The first send: create (once), move the draft, send. The thread id once
   * the prompt was sent, else null with the reason in the state. `alive` is
   * false once the user left the screen; then nothing is sent.
   */
  async submit(
    message: FirstMessage,
    create: () => UiCommand,
    alive: () => boolean,
  ): Promise<string | null> {
    if (this.#state.busy || this.#state.pendingSend !== null) return null;
    this.#set({ busy: true, problem: null });
    try {
      if (!this.#state.checked) await this.#reconcile();
      if (!this.#state.checked || this.#state.heldCreate !== null) return null;
      const threadId = this.#state.threadId ?? (await this.#create(create()));
      if (threadId === null) return null;
      if (!(await this.#move(threadId)) || !alive()) return null;
      const sent = await this.data.send(this.machineId, {
        threadId,
        draftKey: createdThreadKey(threadId),
        text: message.text,
        contextSource: message.contextSource,
        attachments: message.attachments,
        delivery: "prompt",
      });
      return this.#afterSend(sent.commandId, sent, threadId);
    } catch (error) {
      this.#set({
        problem: `${describeFailure("Send", this.label, error)} Your message is kept.`,
      });
      return null;
    } finally {
      this.#set({ busy: false });
    }
  }

  /** The informed retry of a recovered send the server never received: same command id. */
  async retrySend(commandId: string): Promise<string | null> {
    const threadId = this.#state.threadId;
    if (this.#state.busy || this.#state.pendingSend !== null || threadId === null) return null;
    this.#set({ busy: true, problem: null });
    try {
      const outcome = await this.data.retry(commandId);
      return await this.#afterSend(commandId, outcome, threadId);
    } catch (error) {
      this.#set({ problem: describeFailure("Retry", this.label, error) });
      return null;
    } finally {
      this.#set({ busy: false });
    }
  }

  /** Asks the server what became of the unresolved first send. */
  async checkSend(): Promise<string | null> {
    const { pendingSend: commandId, threadId } = this.#state;
    if (this.#state.busy || commandId === null || threadId === null) return null;
    this.#set({ busy: true, problem: null });
    try {
      const { record } = await this.data.operationStatus(commandId);
      switch (record.state) {
        case "succeeded":
          await this.data.dismiss(commandId);
          this.#set({ pendingSend: null });
          return threadId;
        case "pending":
        case "unresolved":
          return null;
        default:
          // Refused, never received or uncertain: the message is back below.
          this.#set({ pendingSend: null });
          if (record.state === "failed") await this.data.dismiss(commandId);
          return null;
      }
    } catch (error) {
      this.#set({ problem: describeFailure("Check message", this.label, error) });
      return null;
    } finally {
      this.#set({ busy: false });
    }
  }

  /**
   * The user's informed decision to create a new thread after an earlier
   * create of this draft that never arrived, is uncertain, or whose thread
   * can't be found: the old record goes, the next send creates.
   */
  async releaseCreate(): Promise<void> {
    const held = this.#state.heldCreate;
    if (!held || held.kind === "unknown" || this.#state.busy) return;
    await this.data.dismiss(held.commandId);
    this.#set({ heldCreate: null, problem: null });
  }

  async #reconcile(): Promise<void> {
    const owned = await this.data.ownedOperations(this.machineId, this.key);
    const record = owned.find((entry) => entry.kind === "threads.create");
    if (!record) {
      this.#set({ checked: true, heldCreate: null });
      return;
    }
    let state = record.state;
    let result: UiCommandResult | null = null;
    if (state === "succeeded" || state === "pending" || state === "unresolved") {
      const status = await this.data.operationStatus(record.commandId);
      state = status.record.state;
      result = status.result;
    }
    switch (state) {
      case "succeeded": {
        const created = result ? threadOf(result) : null;
        this.#set(
          created
            ? { checked: true, heldCreate: null, threadId: created.id }
            : { checked: true, heldCreate: { commandId: record.commandId, kind: "pruned" } },
        );
        return;
      }
      case "failed":
        await this.data.dismiss(record.commandId);
        this.#set({ checked: true, heldCreate: null });
        return;
      case "not_received":
      case "uncertain":
        this.#set({ checked: true, heldCreate: { commandId: record.commandId, kind: state } });
        return;
      case "pending":
      case "unresolved":
        this.#set({ checked: true, heldCreate: { commandId: record.commandId, kind: "unknown" } });
    }
  }

  /** `threads.create` owned by this draft; the thread id, or null with the reason set. */
  async #create(command: UiCommand): Promise<string | null> {
    const outcome = await this.data.mutate(this.machineId, command, { owner: this.key });
    switch (outcome.state) {
      case "failed":
        await this.data.dismiss(outcome.commandId);
        this.#set({
          problem: `${describeFailure("Create thread", this.label, outcome.error)} Your message is kept.`,
        });
        return null;
      case "unresolved":
        this.#set({ heldCreate: { commandId: outcome.commandId, kind: "unknown" } });
        return null;
      case "succeeded": {
        const created = outcome.result ? threadOf(outcome.result) : null;
        if (!created) {
          this.#set({ heldCreate: { commandId: outcome.commandId, kind: "pruned" } });
          return null;
        }
        this.#set({ threadId: created.id });
        return created.id;
      }
    }
  }

  /** Moves the draft to the created thread (once); the screen then follows that key. */
  async #move(threadId: string): Promise<boolean> {
    if (this.#state.draftKey.kind === "thread") return true;
    try {
      await this.data.moveDraft(this.machineId, this.key, createdThreadKey(threadId));
    } catch (error) {
      this.#set({
        problem: `${describeFailure("Keep draft", this.label, error)} Your message is kept here.`,
      });
      return false;
    }
    this.#set({ draftKey: createdThreadKey(threadId) });
    // The create served its draft; its owned record goes with the move.
    const owned = await this.data.ownedOperations(this.machineId, createdThreadKey(threadId));
    for (const entry of owned) {
      if (entry.kind === "threads.create" && entry.state === "succeeded") {
        await this.data.dismiss(entry.commandId);
      }
    }
    return true;
  }

  async #afterSend(
    commandId: string,
    outcome: MutationOutcome,
    threadId: string,
  ): Promise<string | null> {
    switch (outcome.state) {
      case "succeeded":
        await this.data.dismiss(commandId);
        return threadId;
      case "unresolved":
        this.#set({
          pendingSend: commandId,
          problem: `${unresolvedSentence("Send", this.label)} Your message is held until then.`,
        });
        return null;
      case "failed":
        await this.data.dismiss(commandId);
        this.#set({
          problem: `${describeFailure("Send", this.label, outcome.error)} The thread was created; your message is below.`,
        });
        return null;
    }
  }

  #set(change: Partial<FlowState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}

function threadOf(result: UiCommandResult): ThreadSummary | null {
  return resultOf(result, "threads.create")?.result ?? null;
}
