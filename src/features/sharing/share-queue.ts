import type { InboxShare, ShareFiles, ShareInbox } from "./inbox";
import { prepareShare, type FitImage, type PreparedShare } from "./prepare";

export type QueueState =
  | { readonly kind: "idle"; readonly shares: readonly InboxShare[] }
  | { readonly kind: "failed"; readonly shares: readonly InboxShare[]; readonly message: string };

/**
 * The shares waiting in the inbox, for the share sheet and Home's notice.
 * `refresh` collects new shares and lists them; runs are serialised, so a
 * launch, a foreground and a link arriving together collect once each in
 * turn and never copy the same share twice.
 */
export class ShareQueue {
  private state: QueueState = { kind: "idle", shares: [] };
  private readonly listeners = new Set<() => void>();
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly inbox: () => ShareInbox,
    private readonly files: Pick<ShareFiles, "readBytes">,
    private readonly fit: FitImage,
  ) {}

  readonly get = (): QueueState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  refresh(): Promise<void> {
    const run = this.tail.then(async () => {
      try {
        const inbox = this.inbox();
        await inbox.collect();
        this.set({ kind: "idle", shares: inbox.list() });
      } catch (error) {
        this.set({
          kind: "failed",
          shares: this.state.shares,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    });
    this.tail = run;
    return run;
  }

  /** Reads, fits and encodes `share` for review. */
  prepare(share: InboxShare): Promise<PreparedShare> {
    return prepareShare(share, this.files, this.fit);
  }

  /** Deletes a share from the inbox: applied to a draft, or discarded. */
  remove(id: string): void {
    this.inbox().remove(id);
    this.set({ ...this.state, shares: this.state.shares.filter((s) => s.manifest.id !== id) });
  }

  private set(state: QueueState): void {
    this.state = state;
    for (const listener of [...this.listeners]) listener();
  }
}
