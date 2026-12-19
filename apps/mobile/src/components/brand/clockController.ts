/** Decides when the clock runs: in front, motion allowed, and at least one motif holding it. */
export class BrandClockController {
  private consumers = 0;
  private appActive = true;
  // Reduced until told otherwise, so nothing moves before the OS setting is known.
  private reducedMotion = true;
  private running = false;
  private driver: ((running: boolean) => void) | null = null;

  get isRunning(): boolean {
    return this.running;
  }

  get consumerCount(): number {
    return this.consumers;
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

  private update(): void {
    const running = this.appActive && !this.reducedMotion && this.consumers > 0;
    if (running === this.running) return;
    this.running = running;
    this.driver?.(running);
  }
}
