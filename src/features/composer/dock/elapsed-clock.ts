import { createContext } from "react";
import { AppState, type NativeEventSubscription } from "react-native";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/**
 * Milliseconds until `pendingWorkElapsed` shows something else for an
 * elapsed `ms`: it reads `Ns` and `Nm Ns` under an hour (a new value each
 * second), `Nh Nm` after (a new value each minute).
 */
export function nextElapsedChange(ms: number): number {
  const step = ms >= HOUR ? MINUTE : SECOND;
  return step - (Math.max(0, ms) % step);
}

/** Milliseconds until a text that shows seconds at every length (`Working for 1h 2m 5s`) changes. */
export function nextSecondChange(ms: number): number {
  return SECOND - (Math.max(0, ms) % SECOND);
}

/**
 * The composer's time-driven renders (elapsed texts, the settling banner's
 * stuck deadline) on one timer (PERFORMANCE.md §6: no per-item polling).
 * Each subscriber asks to be woken at one moment; the clock keeps a single
 * timeout for the earliest, wakes only those due, and wakes none while the
 * app is in the background. On returning to the foreground everyone is
 * woken once to catch up and reschedule.
 */
export class ElapsedClock {
  private readonly due = new Map<object, { readonly at: number; readonly wake: () => void }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = Infinity;
  private appState: NativeEventSubscription | null = null;
  private foreground = AppState.currentState !== "background";

  /** The monotonic time the elapsed values are read against. */
  now(): number {
    return performance.now();
  }

  /** Wakes `key` once, `delay` ms from now (replacing its earlier request). */
  wakeIn(key: object, delay: number, wake: () => void): void {
    this.due.set(key, { at: this.now() + Math.max(0, delay), wake });
    this.watchAppState();
    this.settle();
  }

  cancel(key: object): void {
    this.due.delete(key);
    this.settle();
  }

  /** Subscribers waiting (tests). */
  get size(): number {
    return this.due.size;
  }

  /** Whether its one timeout is set (tests). */
  get armed(): boolean {
    return this.timer !== null;
  }

  /** Whether it listens for the app's foreground state (tests). */
  get listening(): boolean {
    return this.appState !== null;
  }

  private watchAppState(): void {
    if (this.appState) return;
    this.foreground = AppState.currentState !== "background";
    this.appState = AppState.addEventListener("change", (state) => {
      const foreground = state !== "background";
      if (foreground === this.foreground) return;
      this.foreground = foreground;
      if (!foreground) {
        this.disarm();
        return;
      }
      // Back in front: every text shows its current value and reschedules.
      const waiting = [...this.due.values()];
      this.due.clear();
      for (const entry of waiting) entry.wake();
      this.settle();
    });
  }

  /**
   * After any change: with nobody waiting (a last one-shot request fired or
   * was cancelled) no timer and no AppState listener are kept; otherwise the
   * one timeout is set for the earliest.
   */
  private settle(): void {
    if (this.due.size > 0) {
      this.arm();
      return;
    }
    this.disarm();
    this.appState?.remove();
    this.appState = null;
  }

  private arm(): void {
    if (!this.foreground) return;
    let earliest = Infinity;
    for (const entry of this.due.values()) earliest = Math.min(earliest, entry.at);
    if (earliest === this.timerAt && this.timer !== null) return;
    this.disarm();
    if (earliest === Infinity) return;
    this.timerAt = earliest;
    this.timer = setTimeout(() => this.fire(), Math.max(0, earliest - this.now()));
  }

  private disarm(): void {
    clearTimeout(this.timer ?? undefined);
    this.timer = null;
    this.timerAt = Infinity;
  }

  private fire(): void {
    this.timer = null;
    this.timerAt = Infinity;
    const now = this.now();
    const woken: (() => void)[] = [];
    for (const [key, entry] of this.due) {
      if (entry.at > now) continue;
      this.due.delete(key);
      woken.push(entry.wake);
    }
    for (const wake of woken) wake();
    this.settle();
  }
}

/** The app's elapsed clock. */
export const elapsedClock = new ElapsedClock();

/**
 * False while the composer is covered (another screen in front of its
 * thread): its elapsed texts and deadline stop asking to be woken, and catch
 * up when it is in front again.
 */
export const ElapsedVisible = createContext(true);
