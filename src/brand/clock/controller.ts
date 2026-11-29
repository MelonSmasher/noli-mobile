/**
 * Decides when the shared brand clock runs. It runs only while the app is in
 * the foreground, reduced motion is off, and at least one motif is animating
 * on a focused screen in a visible row; otherwise its frame callback is
 * stopped, so no frame work happens at all. Motifs register through
 * `acquire()` only while they are focused and visible.
 */
export interface FrameDriver {
  setRunning(running: boolean): void;
}

export class ClockController {
  private consumers = 0;
  private appActive = true;
  private reducedMotion = false;
  private running = false;
  private readonly listeners = new Set<(running: boolean) => void>();

  constructor(private readonly driver: FrameDriver) {}

  get isRunning(): boolean {
    return this.running;
  }

  get consumerCount(): number {
    return this.consumers;
  }

  setAppActive(active: boolean): void {
    this.appActive = active;
    this.update();
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    this.update();
  }

  /** Registers one animating motif; the returned function releases it exactly once. */
  acquire(): () => void {
    this.consumers += 1;
    this.update();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.consumers -= 1;
      this.update();
    };
  }

  /** Bound, so it can be passed to `useSyncExternalStore` as is. */
  readonly subscribe = (listener: (running: boolean) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(): void {
    const running = this.appActive && !this.reducedMotion && this.consumers > 0;
    if (running === this.running) return;
    this.running = running;
    this.driver.setRunning(running);
    for (const listener of this.listeners) listener(running);
  }
}
