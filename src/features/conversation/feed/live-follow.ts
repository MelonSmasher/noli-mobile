/*
 * Adapted from T3 Code apps/mobile/src/features/threads/thread-feed-live-follow.ts
 * (T3 main 26fffe5a), Copyright (c) 2026 T3 Tools Inc., MIT License.
 */

/**
 * What can change whether the feed follows its live end. A "user scroll
 * session" runs from drag start through the end of its momentum; only scroll
 * events inside one can break following, so content-position corrections and
 * programmatic scrolls never strand a reader who was following.
 */
export type LiveFollowEvent =
  | { readonly type: "reset" }
  | { readonly type: "user-scroll-begin" }
  | {
      readonly type: "user-scroll-end";
      readonly isAtEnd: boolean;
      readonly userScrollSessionActive: boolean;
    }
  | {
      readonly type: "scroll" | "disclosure-settled";
      readonly isAtEnd: boolean;
      readonly userScrollSessionActive: boolean;
    };

/**
 * Whether the feed keeps its end in view after `event`. A drag stops
 * following before its first scroll event (so a streaming chunk cannot pull
 * the reader back between touch-down and the drag escaping); only reaching
 * the actual end re-arms it; a disclosure that settled follows only if it
 * left the end in view and no drag is under way.
 */
export function resolveLiveFollow(current: boolean, event: LiveFollowEvent): boolean {
  switch (event.type) {
    case "reset":
      return true;
    case "user-scroll-begin":
      return false;
    case "user-scroll-end":
      return event.userScrollSessionActive ? event.isAtEnd : current;
    case "disclosure-settled":
      return !event.userScrollSessionActive && event.isAtEnd;
    case "scroll":
      if (event.userScrollSessionActive) return false;
      return event.isAtEnd ? true : current;
  }
}
