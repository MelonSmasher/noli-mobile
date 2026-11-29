import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

export interface InboxNotice {
  readonly id: number;
  readonly tone: "info" | "warn" | "bad";
  readonly title: string;
  readonly detail?: string;
  /** e.g. "Open" for the thread an approved proposal created. */
  readonly action?: { readonly label: string; readonly run: () => void };
}

/** How long a notice stays; one with an action stays longer so it can be reached. */
export const NOTICE_MS = { plain: 4_000, withAction: 8_000 } as const;

/**
 * The latest lifecycle outcome to tell the user about: failures, skipped
 * bulk rows, unknown results. One at a time; a newer one replaces it.
 * Shown on Home (where actions land after popping back) and announced to
 * screen readers.
 */
class NoticeStore {
  private current: InboxNotice | null = null;
  private nextId = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): InboxNotice | null => this.current;

  show(notice: Omit<InboxNotice, "id">): void {
    clearTimeout(this.timer);
    const id = ++this.nextId;
    this.current = { id, ...notice };
    this.timer = setTimeout(
      () => this.dismiss(id),
      notice.action ? NOTICE_MS.withAction : NOTICE_MS.plain,
    );
    AccessibilityInfo.announceForAccessibility(
      notice.detail ? `${notice.title}. ${notice.detail}` : notice.title,
    );
    this.emit();
  }

  /** Dismisses `id`, or whatever is shown. */
  dismiss(id?: number): void {
    if (!this.current || (id !== undefined && this.current.id !== id)) return;
    clearTimeout(this.timer);
    this.current = null;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const inboxNotices = new NoticeStore();

export function useInboxNotice(): InboxNotice | null {
  return useSyncExternalStore(inboxNotices.subscribe, inboxNotices.get);
}
