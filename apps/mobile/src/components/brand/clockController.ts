/** Decides when the clock runs: in front, motion allowed, and at least one motif holding it. */
export class BrandClockController {
  private consumers = 0;
  private appActive = true;
  private reducedMotion = false;
  private running = false;
  private driver: ((running: boolean) => void) | null = null;
  private readonly listeners = new Set<() => void>();

  get isRunning(): boolean {
    return this.running;
  }

  get consumerCount(): number {
    return this.consumers;
  }

  get isReducedMotion(): boolean {
    return this.reducedMotion;
  }

  attach(driver: (running: boolean) => void): () => void {
    this.driver = driver;
    this.running = false;
    this.update();
    return () => {
      if (this.driver === driver) this.driver = null;
    };
  }

  setAppActive(active: boolean): void {
    this.appActive = active;
    this.update();
  }

  setReducedMotion(reduced: boolean): void {
    if (reduced === this.reducedMotion) return;
    this.reducedMotion = reduced;
    this.update();
    for (const listener of this.listeners) listener();
  }

  /** Calls `listener` whenever the reduced-motion setting changes. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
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

  private update(): void {
    const running = this.appActive && !this.reducedMotion && this.consumers > 0;
    if (running === this.running) return;
    this.running = running;
    this.driver?.(running);
  }
}
