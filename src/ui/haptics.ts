import * as Haptics from "expo-haptics";

/**
 * Every haptic the app plays, by the moment it marks (follows
 * T3 Code). Call sites name the moment, never an expo-haptics style, so the map
 * is the single place the feel is decided. No sounds accompany any of them.
 */
export const HAPTIC_MAP = {
  /** Choosing an option, toggling a row, picking from a list. */
  selection: { kind: "impact", style: Haptics.ImpactFeedbackStyle.Light },
  /** Settle, snooze, archive and other list actions (T3 `useThreadListActions`). */
  listAction: { kind: "impact", style: Haptics.ImpactFeedbackStyle.Light },
  /** Copying text (T3 `copyTextWithHaptic`). */
  copy: { kind: "impact", style: Haptics.ImpactFeedbackStyle.Light },
  /** A full swipe crosses the commit threshold (T3 `thread-swipe-actions`). */
  swipeArmed: { kind: "impact", style: Haptics.ImpactFeedbackStyle.Medium },
  /** A long press opens a menu (T3 `ControlPillMenu`). */
  longPressMenu: { kind: "impact", style: Haptics.ImpactFeedbackStyle.Medium },
  /** Git actions finishing (T3 `GitActionProgressOverlay`). */
  gitActionSucceeded: { kind: "notification", type: Haptics.NotificationFeedbackType.Success },
  gitActionFailed: { kind: "notification", type: Haptics.NotificationFeedbackType.Error },
  /** Copying a thread's context for another agent. */
  copyContextSucceeded: { kind: "notification", type: Haptics.NotificationFeedbackType.Success },
  copyContextFailed: { kind: "notification", type: Haptics.NotificationFeedbackType.Error },
  /** Pairing and QR scanning (T3 `ConnectionsNewRouteScreen.tsx:145-168`). */
  pairingSucceeded: { kind: "notification", type: Haptics.NotificationFeedbackType.Success },
  pairingFailed: { kind: "notification", type: Haptics.NotificationFeedbackType.Error },
  qrInvalid: { kind: "notification", type: Haptics.NotificationFeedbackType.Error },
  /** The microphone opens and closes for dictation. */
  dictationStart: { kind: "impact", style: Haptics.ImpactFeedbackStyle.Medium },
  dictationStop: { kind: "impact", style: Haptics.ImpactFeedbackStyle.Light },
  /** Assistant text arriving (T3 `useStreamingHaptics`), throttled by StreamingHaptics. */
  streamingTick: { kind: "selection" },
} as const satisfies Record<string, HapticFeedback>;

export type HapticFeedback =
  | { readonly kind: "impact"; readonly style: Haptics.ImpactFeedbackStyle }
  | { readonly kind: "notification"; readonly type: Haptics.NotificationFeedbackType }
  | { readonly kind: "selection" };

export type HapticMoment = keyof typeof HAPTIC_MAP;

let enabled = true;

/** Settings → Haptics (device-local); applies to the next haptic. */
export function setHapticsEnabled(value: boolean): void {
  enabled = value;
}

/**
 * Plays the haptic for a moment, unless haptics are off on this phone.
 * Fire-and-forget: a device without a haptic engine (or Android with touch
 * feedback off) rejects, and that is not an app error worth surfacing.
 */
export function playHaptic(moment: HapticMoment): void {
  if (!enabled) return;
  const feedback: HapticFeedback = HAPTIC_MAP[moment];
  const played =
    feedback.kind === "impact"
      ? Haptics.impactAsync(feedback.style)
      : feedback.kind === "notification"
        ? Haptics.notificationAsync(feedback.type)
        : Haptics.selectionAsync();
  played.catch(() => undefined);
}

/** Minimum gap between ticks while one message streams (T3: 320 ms). */
export const STREAMING_TICK_MS = 320;

export interface StreamingMessage {
  readonly id: string;
  readonly textLength: number;
}

/**
 * Decides when assistant streaming plays a tick. The first observation of a
 * thread only records state (opening a thread mid-stream is silent); a new
 * streaming message ticks at once; growth of the same message ticks at most
 * every STREAMING_TICK_MS.
 *
 * Adapted from T3 Code `useStreamingHaptics`
 * (apps/mobile/src/features/threads/ThreadDetailScreen.tsx), Copyright (c) 2026
 * T3 Tools Inc., MIT License. Extracted from the hook into a testable class.
 */
export class StreamingHaptics {
  private threadId: string | null = null;
  private last: StreamingMessage | null = null;
  private lastTickAt = Number.NEGATIVE_INFINITY;

  /** Returns true when a tick should play for this observation. */
  observe(threadId: string, streaming: StreamingMessage | null, now: number): boolean {
    if (this.threadId !== threadId) {
      this.threadId = threadId;
      this.last = streaming;
      return false;
    }
    const previous = this.last;
    this.last = streaming;
    if (!streaming) return false;
    const isNewStream = previous?.id !== streaming.id;
    const grew = previous?.id === streaming.id && streaming.textLength > previous.textLength;
    if (!isNewStream && !grew) return false;
    if (!isNewStream && now - this.lastTickAt < STREAMING_TICK_MS) return false;
    this.lastTickAt = now;
    return true;
  }
}
