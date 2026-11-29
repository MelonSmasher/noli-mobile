import { StaleNamespaceError, type NamespaceHandle } from "../storage/context";
import {
  DraftTooLargeError,
  type DraftContent,
  type DraftKey,
  type DraftStore,
} from "../storage/drafts";
import type { Scheduler } from "../storage/persistence";

/** Drafts are written at most 500 ms after an edit. */
export const DRAFT_DELAY_MS = 500;

/**
 * Everything that touches one draft runs here, one task at a time: its
 * delayed save, a send's handoff, a restore or discard, a move, a reload.
 * A save takes the newest content only when it runs, so a save queued
 * behind a restore writes what the restore left, never what it replaced;
 * and a reload never reads the store while one of these is half done.
 */
export class DraftLane {
  private tail: Promise<unknown> = Promise.resolve();
  private pending: { readonly ns: NamespaceHandle; readonly content: DraftContent } | null = null;
  private timer: unknown = null;
  /** Counts `cancel` calls, so a save failing after one isn't put back. */
  private cancels = 0;

  constructor(
    private readonly key: DraftKey,
    private readonly drafts: () => DraftStore,
    private readonly scheduler: Scheduler,
    private readonly onError: (error: unknown) => void,
  ) {}

  /** Runs `task` after everything queued before it. */
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Saves `content` (the composer's newest) within 500 ms of the first unsaved edit. */
  save(ns: NamespaceHandle, content: DraftContent): void {
    this.pending = { ns, content };
    if (this.timer !== null) return;
    this.timer = this.scheduler.setTimeout(() => {
      this.timer = null;
      this.run(() => this.write()).catch(this.onError);
    }, DRAFT_DELAY_MS);
  }

  /** Drops the pending save: whoever calls this writes the draft itself. */
  cancel(): void {
    this.pending = null;
    this.cancels++;
    this.stopTimer();
  }

  /** Writes the pending save now, after everything queued before it. */
  flush(): Promise<void> {
    this.stopTimer();
    return this.run(() => this.write());
  }

  /** Writes the pending save; only from inside a task of this lane. */
  async write(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    const cancels = this.cancels;
    try {
      await this.drafts().save(pending.ns, this.key, pending.content);
    } catch (error) {
      // A draft for a forgotten server, or one over the size bound, can never
      // be saved: report it. Anything else stays pending for the next edit
      // or flush, unless newer content came or the save was cancelled
      // meanwhile (the draft was sent or deleted).
      if (error instanceof StaleNamespaceError || error instanceof DraftTooLargeError) {
        this.onError(error);
        return;
      }
      if (this.cancels === cancels) this.pending ??= pending;
      throw error;
    }
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    this.scheduler.clearTimeout(this.timer);
    this.timer = null;
  }
}
