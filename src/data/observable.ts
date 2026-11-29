import type { Scheduler } from "../storage/persistence";

/** Time and frames, injectable so tests drive them. */
export interface Clock extends Scheduler {
  /** Runs `callback` before the next frame (`requestAnimationFrame` in the app). */
  frame(callback: () => void): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  frame: (callback) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => callback());
    else setTimeout(callback, 16);
  },
};

/**
 * A value screens read through `useSyncExternalStore`. Changes publish at
 * most once per frame: `set` stages the newest value and the next frame
 * publishes it, so a burst of stream batches is one React commit. `get`
 * returns the published value only, so React never sees a value it was not
 * told about.
 */
export class Observable<T> {
  private published: T;
  private staged: T;
  private scheduled = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    initial: T,
    private readonly clock: Clock,
  ) {
    this.published = initial;
    this.staged = initial;
  }

  readonly get = (): T => this.published;

  /** The newest value, published or not. */
  peek(): T {
    return this.staged;
  }

  set(value: T): void {
    if (Object.is(value, this.staged)) return;
    this.staged = value;
    if (this.scheduled) return;
    this.scheduled = true;
    this.clock.frame(() => this.publish());
  }

  /** Publishes the staged value now (tests and teardown). */
  publish(): void {
    this.scheduled = false;
    if (Object.is(this.staged, this.published)) return;
    this.published = this.staged;
    for (const listener of [...this.listeners]) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}
